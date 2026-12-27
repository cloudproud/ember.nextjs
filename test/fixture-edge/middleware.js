import { NextResponse } from 'next/server'
import { traceAction, traceClient, traceJob } from '@cloudproud/ember.nextjs/action'

// The calls trace nothing here, but the work inside them has to run.
export async function middleware() {
  const values = [
    await traceAction('check', async () => 'action'),
    await traceClient({ rpc: 'grpc' }, async () => 'client'),
    await traceJob('refresh', () => 'job'),
  ]
  const response = NextResponse.next()
  response.headers.set('x-middleware', values.join())
  return response
}
