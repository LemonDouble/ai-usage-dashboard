import { NextResponse } from 'next/server';
import { getAllRateLimits } from '@/lib/rateLimits';

export async function GET() {
  return NextResponse.json(await getAllRateLimits());
}
