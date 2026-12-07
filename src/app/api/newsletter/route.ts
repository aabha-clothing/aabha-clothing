import { NextResponse } from 'next/server';
import fs from 'fs';
import path from 'path';
import { prisma } from '../../../lib/db';
import { isAuthorizedAdmin } from '../../../lib/auth-guard';

export interface Subscriber {
  id: string;
  email: string;
  subscribedAt: string;
  source: string;
}

const NEWSLETTER_FILE_PATH = path.join(process.cwd(), 'data', 'newsletter.json');
let inMemoryNewsletterCache: Subscriber[] | null = null;

function ensureNewsletterFile(): void {
  try {
    const dir = path.join(process.cwd(), 'data');
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    if (!fs.existsSync(NEWSLETTER_FILE_PATH)) {
      fs.writeFileSync(NEWSLETTER_FILE_PATH, JSON.stringify([], null, 2), 'utf-8');
    }
  } catch {
    // Read-only filesystem
  }
}

function readLocalSubscribers(): Subscriber[] {
  if (inMemoryNewsletterCache !== null) return inMemoryNewsletterCache;
  try {
    ensureNewsletterFile();
    if (fs.existsSync(NEWSLETTER_FILE_PATH)) {
      inMemoryNewsletterCache = JSON.parse(fs.readFileSync(NEWSLETTER_FILE_PATH, 'utf-8')) || [];
      return inMemoryNewsletterCache!;
    }
  } catch {
    // ignore
  }
  return [];
}

function saveLocalSubscribers(subscribers: Subscriber[]): void {
  inMemoryNewsletterCache = subscribers;
  try {
    ensureNewsletterFile();
    fs.writeFileSync(NEWSLETTER_FILE_PATH, JSON.stringify(subscribers, null, 2), 'utf-8');
  } catch {
    // Read-only filesystem
  }
}

// GET /api/newsletter — List all newsletter subscribers (Admin Only)
export async function GET(request: Request) {
  try {
    if (!isAuthorizedAdmin(request)) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized: Administrator access required' },
        { status: 401 }
      );
    }

    let subscribers: Subscriber[];
    if (process.env.DATABASE_URL && prisma) {
      const rows = await prisma.subscriber.findMany({ orderBy: { subscribedAt: 'desc' } });
      subscribers = rows.map((r) => ({
        id: r.id,
        email: r.email,
        source: r.source,
        subscribedAt: r.subscribedAt.toISOString(),
      }));
    } else {
      subscribers = [...readLocalSubscribers()].sort(
        (a, b) => new Date(b.subscribedAt).getTime() - new Date(a.subscribedAt).getTime()
      );
    }

    return NextResponse.json({
      success: true,
      subscribers,
      totalCount: subscribers.length,
    });
  } catch {
    return NextResponse.json(
      { success: false, error: 'Failed to fetch subscribers' },
      { status: 500 }
    );
  }
}

// POST /api/newsletter — Subscribe to newsletter (Public Storefront)
export async function POST(request: Request) {
  try {
    const body = await request.json();
    const { email } = body;

    if (!email || typeof email !== 'string') {
      return NextResponse.json(
        { success: false, error: 'Valid email address is required' },
        { status: 400 }
      );
    }

    const cleanEmail = email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      return NextResponse.json(
        { success: false, error: 'Please enter a valid email address format' },
        { status: 400 }
      );
    }

    const newSubscriber: Subscriber = {
      id: `sub_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
      email: cleanEmail,
      subscribedAt: new Date().toISOString(),
      source: 'Storefront Footer',
    };

    if (process.env.DATABASE_URL && prisma) {
      const existing = await prisma.subscriber.findUnique({ where: { email: cleanEmail } });
      if (existing) {
        return NextResponse.json({
          success: true,
          message: 'You are already subscribed to AABHA CLOTHING private previews.',
          alreadySubscribed: true,
        });
      }
      await prisma.subscriber.create({
        data: {
          id: newSubscriber.id,
          email: newSubscriber.email,
          source: newSubscriber.source,
        },
      });
    } else {
      const subscribers = readLocalSubscribers();
      if (subscribers.some((s) => s.email.toLowerCase() === cleanEmail)) {
        return NextResponse.json({
          success: true,
          message: 'You are already subscribed to AABHA CLOTHING private previews.',
          alreadySubscribed: true,
        });
      }
      subscribers.unshift(newSubscriber);
      saveLocalSubscribers(subscribers);
    }

    return NextResponse.json({
      success: true,
      message: 'Thank you for subscribing to AABHA CLOTHING private previews.',
      subscriber: newSubscriber,
    });
  } catch (error) {
    console.error('Newsletter subscription error:', error);
    return NextResponse.json(
      { success: false, error: 'Failed to process subscription' },
      { status: 500 }
    );
  }
}

// DELETE /api/newsletter — Remove subscriber (Admin Only)
export async function DELETE(request: Request) {
  try {
    if (!isAuthorizedAdmin(request)) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized: Admin authorization required' },
        { status: 401 }
      );
    }

    const { searchParams } = new URL(request.url);
    const id = searchParams.get('id');

    if (!id) {
      return NextResponse.json({ success: false, error: 'Subscriber ID is required' }, { status: 400 });
    }

    if (process.env.DATABASE_URL && prisma) {
      await prisma.subscriber.deleteMany({
        where: { OR: [{ id }, { email: id.toLowerCase() }] },
      });
      return NextResponse.json({ success: true, message: 'Subscriber removed successfully' });
    }

    const subscribers = readLocalSubscribers();
    const filtered = subscribers.filter((s) => s.id !== id && s.email !== id);
    saveLocalSubscribers(filtered);

    return NextResponse.json({ success: true, message: 'Subscriber removed successfully' });
  } catch {
    return NextResponse.json({ success: false, error: 'Failed to delete subscriber' }, { status: 500 });
  }
}
