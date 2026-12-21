declare function open(key: string, service: string): open.Sensor

declare namespace open {
  interface Sensor {
    record(span: string): void
    stats(): { accepted: number; dropped: number; queued: number }
    stop(): void
  }
}

export = open
