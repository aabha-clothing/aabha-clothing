import { NextResponse } from 'next/server';
import fs from 'fs';
import path from 'path';
import { prisma } from '../../../lib/db';
import { isAuthorizedAdmin } from '../../../lib/auth-guard';

export interface SanitizedCustomer {
  id: string;
  name: string;
  email: string;
  phone: string;
  createdAt: string;
  orderCount: number;
  totalSpent: number;
}

const USERS_FILE_PATH = path.join(process.cwd(), 'data', 'users.json');
const ORDERS_FILE_PATH = path.join(process.cwd(), 'data', 'orders.json');

function readLocalUsers(): any[] {
  try {
    if (fs.existsSync(USERS_FILE_PATH)) {
      const data = fs.readFileSync(USERS_FILE_PATH, 'utf-8');
      return JSON.parse(data) || [];
    }
  } catch {
    // ignore
  }
  return [];
}

function saveLocalUsers(users: any[]): void {
  try {
    const dir = path.join(process.cwd(), 'data');
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(USERS_FILE_PATH, JSON.stringify(users, null, 2), 'utf-8');
  } catch {
    // Read-only filesystem
  }
}

async function readOrders(): Promise<any[]> {
  let dbOrders: any[] = [];
  if (process.env.DATABASE_URL && prisma) {
    try {
      dbOrders = await prisma.order.findMany({
        select: { id: true, orderNumber: true, email: true, phone: true, total: true },
      });
    } catch {
      // Fallback
    }
  }
  let localOrders: any[] = [];
  try {
    if (fs.existsSync(ORDERS_FILE_PATH)) {
      const data = fs.readFileSync(ORDERS_FILE_PATH, 'utf-8');
      localOrders = JSON.parse(data);
    }
  } catch {
    localOrders = [];
  }

  if (dbOrders.length === 0) return Array.isArray(localOrders) ? localOrders : [];
  if (!Array.isArray(localOrders) || localOrders.length === 0) return dbOrders;

  const seenIds = new Set(dbOrders.map((o: any) => o.id));
  const seenNums = new Set(dbOrders.map((o: any) => o.orderNumber));
  const merged = [...dbOrders];
  for (const loc of localOrders) {
    if (loc && !seenIds.has(loc.id) && !seenNums.has(loc.orderNumber)) {
      merged.push(loc);
    }
  }
  return merged;
}

// GET /api/customers — List all registered customer accounts (Admin Only)
export async function GET(request: Request) {
  try {
    if (!isAuthorizedAdmin(request)) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized: Administrator access required' },
        { status: 401 }
      );
    }

    let rawUsers: any[] = [];
    if (process.env.DATABASE_URL && prisma) {
      try {
        rawUsers = await prisma.user.findMany({
          orderBy: { createdAt: 'desc' },
          select: { id: true, name: true, email: true, phone: true, createdAt: true },
        });
      } catch (err) {
        console.warn('Prisma customers GET notice:', err);
        rawUsers = readLocalUsers();
      }
    } else {
      rawUsers = readLocalUsers();
    }

    const orders = await readOrders();

    // Map and sanitize patron data, never leaking passwordHash or resetToken
    const sanitizedCustomers: SanitizedCustomer[] = rawUsers.map((u: any) => {
      const customerEmail = (u.email || '').toLowerCase().trim();
      const customerPhone = (u.phone || '').trim().replace(/[^0-9]/g, '');

      const matchedOrders = orders.filter((o: any) => {
        const orderEmail = (o.email || '').toLowerCase().trim();
        const orderPhone = (o.phone || '').trim().replace(/[^0-9]/g, '');
        return (
          (customerEmail && orderEmail === customerEmail) ||
          (customerPhone && orderPhone === customerPhone)
        );
      });

      const totalSpent = matchedOrders.reduce(
        (acc: number, curr: any) => acc + (Number(curr.total) || 0),
        0
      );

      return {
        id: u.id,
        name: u.name || 'Patron',
        email: u.email || '',
        phone: u.phone || '',
        createdAt:
          u.createdAt instanceof Date
            ? u.createdAt.toISOString()
            : u.createdAt || new Date().toISOString(),
        orderCount: matchedOrders.length,
        totalSpent,
      };
    });

    sanitizedCustomers.sort(
      (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    );

    return NextResponse.json({
      success: true,
      customers: sanitizedCustomers,
      totalCustomers: sanitizedCustomers.length,
    });
  } catch (error) {
    console.error('Customers GET error:', error);
    return NextResponse.json(
      { success: false, error: 'Failed to fetch customer accounts' },
      { status: 500 }
    );
  }
}

// DELETE /api/customers?id=... — Remove customer account (Admin Only)
export async function DELETE(request: Request) {
  try {
    if (!isAuthorizedAdmin(request)) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized: Administrator access required' },
        { status: 401 }
      );
    }

    const { searchParams } = new URL(request.url);
    const id = searchParams.get('id');

    if (!id) {
      return NextResponse.json(
        { success: false, error: 'Customer ID is required' },
        { status: 400 }
      );
    }

    if (process.env.DATABASE_URL && prisma) {
      const deleted = await prisma.user.deleteMany({ where: { id } });
      if (deleted.count === 0) {
        return NextResponse.json(
          { success: false, error: 'Customer account not found' },
          { status: 404 }
        );
      }
      return NextResponse.json({
        success: true,
        message: 'Customer account deleted successfully',
      });
    }

    const rawUsers = readLocalUsers();
    const filtered = rawUsers.filter((u: any) => u.id !== id);
    if (filtered.length === rawUsers.length) {
      return NextResponse.json(
        { success: false, error: 'Customer account not found' },
        { status: 404 }
      );
    }
    saveLocalUsers(filtered);

    return NextResponse.json({
      success: true,
      message: 'Customer account deleted successfully',
    });
  } catch (error) {
    console.error('Customers DELETE error:', error);
    return NextResponse.json(
      { success: false, error: 'Failed to delete customer account' },
      { status: 500 }
    );
  }
}
