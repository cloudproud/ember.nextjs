import { NextResponse } from 'next/server'
import { claim, recordStatement, setPerson, traceAction, traceClient, traceJob } from '@cloudproud/ember.nextjs/action'

// The calls trace nothing here, but the work inside them has to run.
export async function middleware() {
  setPerson({ id: 1 })
  claim('view', true)
  recordStatement('SELECT 1')
  const values = [
    await traceAction('check', async () => 'action'),
    await traceClient({ rpc: 'grpc' }, async () => 'client'),
    await traceJob('refresh', () => 'job'),
  ]
  const response = NextResponse.next()
  response.headers.set('x-middleware', values.join())
  return response
}
