import { after } from 'next/server'

export async function GET() {
  after(async () => {
    await new Promise(resolve => setTimeout(resolve, 200))
    await fetch(process.env.INVENTORY_URL, { cache: 'no-store' })
  })
  return Response.json('sent')
}
