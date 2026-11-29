import { NextRequest, NextResponse } from 'next/server';
import { getModelUsage } from '@/lib/usage/aggregate';
import { parseProvider } from '@/lib/providers';

export async function GET(req: NextRequest) {
  try {
    const data = await getModelUsage(parseProvider(req.nextUrl.searchParams.get('provider')));
    return NextResponse.json(data);
  } catch (error) {
    console.error('Failed to get model usage:', error);
    return NextResponse.json({ error: 'Failed to parse model usage' }, { status: 500 });
  }
}
