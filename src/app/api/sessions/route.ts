import { NextRequest, NextResponse } from 'next/server';
import { getSessions } from '@/lib/usage/aggregate';
import { parseProvider } from '@/lib/providers';

export async function GET(req: NextRequest) {
  try {
    const data = await getSessions(parseProvider(req.nextUrl.searchParams.get('provider')));
    return NextResponse.json(data);
  } catch (error) {
    console.error('Failed to get sessions:', error);
    return NextResponse.json({ error: 'Failed to parse sessions' }, { status: 500 });
  }
}
