export const runtime = 'edge'

export async function GET(request) {
  if (request.nextUrl.searchParams.has('fail')) throw new Error('private-value')
  return new Response('edge')
}
