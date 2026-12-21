//! Node-API adapter only. Ember's shared sender owns enrollment, local redaction,
//! sealing, signing, bounded queues and retries on a dedicated runtime.
use std::collections::BTreeMap;
use std::time::Duration;

use ed25519_dalek::SigningKey;
use edge_transport::config::{Connection, Enrollment};
use edge_transport::{Metrics, Platform, Sender};
use napi::{Error, Result};
use napi_derive::napi;
use proto::Message;
use proto::otlp::collector::trace::v1::ExportTraceServiceRequest;
use proto::otlp::common::v1::{InstrumentationScope, KeyValue, any_value::Value};
use proto::otlp::resource::v1::Resource;
use proto::otlp::trace::v1::{ResourceSpans, ScopeSpans, Span};
use proto::v1::{TraceExport, capture::Item};
use tokio::runtime::{Builder, Runtime};
use zeroize::{Zeroize, Zeroizing};

#[napi(object)]
pub struct Stats {
    pub accepted: f64,
    pub dropped: f64,
    pub queued: f64,
}

#[napi]
pub struct Sensor {
    sender: Option<Sender>,
    runtime: Option<Runtime>,
    metrics: Metrics,
    service: String,
    malformed: u64,
}

fn configuration_error() -> Error {
    Error::from_reason("Could not initialize the Ember producer")
}

#[napi]
impl Sensor {
    #[napi(constructor)]
    pub fn new(key: String, service: String) -> Result<Self> {
        let mut key = proto::key::decode(&Zeroizing::new(key)).map_err(|_| configuration_error())?;
        let enrollment = match &mut key.enrollment {
            proto::key::Enrollment::Seed(seed) => {
                let signing = SigningKey::from_bytes(seed);
                seed.zeroize();
                Enrollment::Key(signing)
            }
            proto::key::Enrollment::Federated { token_file } if !token_file.is_empty() => {
                Enrollment::TokenFile(token_file.as_str().into())
            }
            _ => return Err(configuration_error()),
        };
        let connection = Connection {
            platform_url: key.platform_url.parse().map_err(|_| configuration_error())?,
            credential: key.credential,
            enrollment,
        };
        let runtime = Builder::new_multi_thread().worker_threads(1).enable_all().build()
            .map_err(|_| configuration_error())?;
        let guard = runtime.enter();
        let metrics = Metrics::new();
        let params = BTreeMap::from([("sdk_version".into(), env!("CARGO_PKG_VERSION").into())]);
        let platform = Platform::connect(connection, None, &params, "nextjs", metrics.clone())
            .map_err(|_| configuration_error())?;
        let sender = platform.sender(&service, "service", &[], None, 4 << 20)
            .map_err(|_| configuration_error())?;
        drop(guard);
        Ok(Self { sender: Some(sender), runtime: Some(runtime), metrics, service, malformed: 0 })
    }

    #[napi]
    pub fn record(&mut self, json: String) {
        let Some(sender) = &self.sender else { return };
        let Ok(span) = serde_json::from_str::<Span>(&json) else {
            self.malformed += 1;
            return;
        };
        let service = KeyValue {
            key: "service.name".into(),
            value: Some(proto::otlp::common::v1::AnyValue {
                value: Some(Value::StringValue(self.service.clone())),
            }),
            ..Default::default()
        };
        let resource = Resource { attributes: vec![service], ..Default::default() };
        let scope = InstrumentationScope { name: "@cloudproud/ember-nextjs".into(), ..Default::default() };
        let scoped = ScopeSpans { scope: Some(scope), spans: vec![span], ..Default::default() };
        let spans = ResourceSpans { resource: Some(resource), scope_spans: vec![scoped], ..Default::default() };
        let export = ExportTraceServiceRequest { resource_spans: vec![spans] };
        sender.try_send(Item::Traces(TraceExport { otlp: export.encode_to_vec(), ..Default::default() }));
    }

    #[napi]
    pub fn stats(&self) -> Stats {
        let node = self.service.as_str();
        let dropped = ["full", "oversize", "source", "invalid", "seal", "refused", "shutdown"]
            .iter().map(|reason| self.metrics.capture_dropped.with_label_values(&[node, reason]).get()).sum::<u64>();
        Stats {
            accepted: self.metrics.capture_shipped.with_label_values(&[node]).get() as f64,
            dropped: (dropped + self.malformed) as f64,
            queued: self.metrics.capture_queue_items.with_label_values(&[node]).get() as f64,
        }
    }

    #[napi]
    pub fn stop(&mut self) {
        self.sender.take();
        if let Some(runtime) = self.runtime.take() {
            runtime.shutdown_timeout(Duration::ZERO);
        }
    }
}

impl Drop for Sensor {
    fn drop(&mut self) {
        self.stop();
    }
}
