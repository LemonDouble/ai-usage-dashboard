import { NextRequest, NextResponse } from 'next/server';
import { getUsageSummary } from '@/lib/usage/aggregate';
import { parseProvider } from '@/lib/providers';

export async function GET(req: NextRequest) {
  try {
    const data = await getUsageSummary(parseProvider(req.nextUrl.searchParams.get('provider')));
    return NextResponse.json(data);
  } catch (error) {
    console.error('Failed to get usage summary:', error);
    return NextResponse.json({ error: 'Failed to parse usage data' }, { status: 500 });
  }
}
