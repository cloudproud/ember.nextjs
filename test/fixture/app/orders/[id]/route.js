export async function GET(_request, { params }) {
  const result = await fetch(process.env.INVENTORY_URL, { cache: 'no-store' })
  return Response.json({ id: (await params).id, stock: await result.text() })
}
