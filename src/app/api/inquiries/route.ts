import { NextResponse } from 'next/server';
import fs from 'fs';
import path from 'path';
import { prisma } from '../../../lib/db';
import { isAuthorizedAdmin } from '../../../lib/auth-guard';
import { sendEmail, escapeHtml } from '../../../lib/email';

export interface CustomerInquiry {
  id: string;
  name: string;
  email: string;
  phone?: string;
  topic: string;
  message: string;
  status: 'UNREAD' | 'RESPONDED' | 'RESOLVED';
  createdAt: string;
}

const INQUIRIES_FILE_PATH = path.join(process.cwd(), 'data', 'inquiries.json');
let inMemoryInquiriesCache: CustomerInquiry[] | null = null;

function ensureInquiriesFile(): void {
  try {
    const dir = path.join(process.cwd(), 'data');
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    if (!fs.existsSync(INQUIRIES_FILE_PATH)) {
      fs.writeFileSync(INQUIRIES_FILE_PATH, JSON.stringify([], null, 2), 'utf-8');
    }
  } catch {
    // Read-only filesystem
  }
}

function readLocalInquiries(): CustomerInquiry[] {
  if (inMemoryInquiriesCache !== null) return inMemoryInquiriesCache;
  try {
    ensureInquiriesFile();
    if (fs.existsSync(INQUIRIES_FILE_PATH)) {
      inMemoryInquiriesCache = JSON.parse(fs.readFileSync(INQUIRIES_FILE_PATH, 'utf-8')) || [];
      return inMemoryInquiriesCache!;
    }
  } catch {
    // ignore
  }
  return [];
}

function saveLocalInquiries(inquiries: CustomerInquiry[]): void {
  inMemoryInquiriesCache = inquiries;
  try {
    ensureInquiriesFile();
    fs.writeFileSync(INQUIRIES_FILE_PATH, JSON.stringify(inquiries, null, 2), 'utf-8');
  } catch {
    // Read-only filesystem
  }
}

// GET /api/inquiries — List all customer inquiries (Admin Only)
export async function GET(request: Request) {
  try {
    if (!isAuthorizedAdmin(request)) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized: Administrator access required' },
        { status: 401 }
      );
    }

    let inquiries: CustomerInquiry[];
    if (process.env.DATABASE_URL && prisma) {
      const rows = await prisma.inquiry.findMany({ orderBy: { createdAt: 'desc' } });
      inquiries = rows.map((r) => ({
        id: r.id,
        name: r.name,
        email: r.email,
        phone: r.phone,
        topic: r.topic,
        message: r.message,
        status: r.status as CustomerInquiry['status'],
        createdAt: r.createdAt.toISOString(),
      }));
    } else {
      inquiries = [...readLocalInquiries()].sort(
        (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
      );
    }

    return NextResponse.json({
      success: true,
      inquiries,
      unreadCount: inquiries.filter((i) => i.status === 'UNREAD').length,
    });
  } catch (error) {
    console.error('Inquiries GET error:', error);
    return NextResponse.json(
      { success: false, error: 'Failed to fetch inquiries' },
      { status: 500 }
    );
  }
}

// POST /api/inquiries — Submit inquiry from storefront Contact Page
export async function POST(request: Request) {
  try {
    const body = await request.json();
    const { name, email, phone, topic, message } = body;

    if (!name || !email || !message) {
      return NextResponse.json(
        { success: false, error: 'Name, email, and message are required' },
        { status: 400 }
      );
    }

    const newInquiry: CustomerInquiry = {
      id: `inq_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
      name: name.trim(),
      email: email.trim().toLowerCase(),
      phone: phone ? phone.trim().replace(/[^0-9]/g, '') : '',
      topic: topic || 'General Inquiry',
      message: message.trim(),
      status: 'UNREAD',
      createdAt: new Date().toISOString(),
    };

    if (process.env.DATABASE_URL && prisma) {
      await prisma.inquiry.create({
        data: {
          id: newInquiry.id,
          name: newInquiry.name,
          email: newInquiry.email,
          phone: newInquiry.phone || '',
          topic: newInquiry.topic,
          message: newInquiry.message,
          status: newInquiry.status,
        },
      });
    } else {
      const inquiries = readLocalInquiries();
      inquiries.unshift(newInquiry);
      saveLocalInquiries(inquiries);
    }

    const adminNotificationEmail = (
      process.env.ADMIN_NOTIFICATION_EMAIL ||
      process.env.ADMIN_EMAIL ||
      ''
    ).trim();
    if (adminNotificationEmail && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(adminNotificationEmail)) {
      sendEmail({
        to: adminNotificationEmail,
        subject: `[NEW INQUIRY] From ${newInquiry.name} (${newInquiry.topic})`,
        html: `
          <div style="font-family: serif; color: #1E1B18; padding: 24px;">
            <h2 style="margin-bottom: 16px;">New Customer Inquiry</h2>
            <p><strong>Name:</strong> ${escapeHtml(newInquiry.name)}</p>
            <p><strong>Email:</strong> ${escapeHtml(newInquiry.email)}</p>
            ${newInquiry.phone ? `<p><strong>Phone:</strong> ${escapeHtml(newInquiry.phone)}</p>` : ''}
            <p><strong>Topic:</strong> ${escapeHtml(newInquiry.topic)}</p>
            <p style="background: #F3EFEA; padding: 16px; border-left: 3px solid #6E5043; margin-top: 12px; font-style: italic;">
              ${escapeHtml(newInquiry.message)}
            </p>
          </div>
        `,
      }).catch((err) => console.warn('Inquiry admin email notice:', err));
    }

    return NextResponse.json({
      success: true,
      message: 'Thank you. Your message has been received by our Client Care atelier.',
      inquiry: newInquiry,
    });
  } catch (error) {
    console.error('Inquiries POST error:', error);
    return NextResponse.json(
      { success: false, error: 'Failed to submit inquiry' },
      { status: 500 }
    );
  }
}

// PATCH /api/inquiries — Update inquiry status (UNREAD, RESPONDED, RESOLVED)
export async function PATCH(request: Request) {
  try {
    if (!isAuthorizedAdmin(request)) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized: Administrator access required' },
        { status: 401 }
      );
    }

    const body = await request.json();
    const { id, status } = body;

    if (!id || !status) {
      return NextResponse.json(
        { success: false, error: 'Inquiry ID and new status are required' },
        { status: 400 }
      );
    }

    if (process.env.DATABASE_URL && prisma) {
      const existing = await prisma.inquiry.findUnique({ where: { id } });
      if (!existing) {
        return NextResponse.json(
          { success: false, error: 'Inquiry record not found' },
          { status: 404 }
        );
      }
      const updated = await prisma.inquiry.update({
        where: { id },
        data: { status },
      });
      return NextResponse.json({
        success: true,
        message: `Inquiry status updated to ${status}`,
        inquiry: {
          ...updated,
          createdAt: updated.createdAt.toISOString(),
        },
      });
    }

    const inquiries = readLocalInquiries();
    const index = inquiries.findIndex((i) => i.id === id);
    if (index === -1) {
      return NextResponse.json(
        { success: false, error: 'Inquiry record not found' },
        { status: 404 }
      );
    }
    inquiries[index].status = status;
    saveLocalInquiries(inquiries);

    return NextResponse.json({
      success: true,
      message: `Inquiry status updated to ${status}`,
      inquiry: inquiries[index],
    });
  } catch (error) {
    console.error('Inquiries PATCH error:', error);
    return NextResponse.json(
      { success: false, error: 'Failed to update inquiry status' },
      { status: 500 }
    );
  }
}

// DELETE /api/inquiries — Delete an inquiry
export async function DELETE(request: Request) {
  try {
    if (!isAuthorizedAdmin(request)) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized: Administrator access required' },
        { status: 401 }
      );
    }

    const url = new URL(request.url);
    const id = url.searchParams.get('id');

    if (!id) {
      return NextResponse.json(
        { success: false, error: 'Inquiry ID is required' },
        { status: 400 }
      );
    }

    if (process.env.DATABASE_URL && prisma) {
      const deleted = await prisma.inquiry.deleteMany({ where: { id } });
      if (deleted.count === 0) {
        return NextResponse.json(
          { success: false, error: 'Inquiry record not found' },
          { status: 404 }
        );
      }
      return NextResponse.json({
        success: true,
        message: 'Inquiry record deleted successfully',
      });
    }

    let inquiries = readLocalInquiries();
    const initialLen = inquiries.length;
    inquiries = inquiries.filter((i) => i.id !== id);
    if (inquiries.length === initialLen) {
      return NextResponse.json(
        { success: false, error: 'Inquiry record not found' },
        { status: 404 }
      );
    }
    saveLocalInquiries(inquiries);

    return NextResponse.json({
      success: true,
      message: 'Inquiry record deleted successfully',
    });
  } catch (error) {
    console.error('Inquiries DELETE error:', error);
    return NextResponse.json(
      { success: false, error: 'Failed to delete inquiry record' },
      { status: 500 }
    );
  }
}
