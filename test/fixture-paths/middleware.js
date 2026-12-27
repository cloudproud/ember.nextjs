import { NextResponse } from 'next/server'

export const config = { runtime: 'nodejs' }

export function middleware(request) {
  if (request.nextUrl.pathname === '/moved') return NextResponse.rewrite(new URL('/shop/nowhere', request.url))
}
