import { NextResponse } from 'next/server';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { prisma } from '../../../lib/db';
import { signJwt, verifyJwt } from '../../../lib/jwt';
import { sendEmail, generatePasswordResetHtml } from '../../../lib/email';

const USERS_FILE_PATH = path.join(process.cwd(), 'data', 'users.json');
let inMemoryUsersCache: any[] | null = null;

function ensureUsersFile(): void {
  try {
    const dir = path.join(process.cwd(), 'data');
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    if (!fs.existsSync(USERS_FILE_PATH)) {
      fs.writeFileSync(USERS_FILE_PATH, JSON.stringify([], null, 2), 'utf-8');
    }
  } catch {
    // Read-only filesystem in cloud deployment
  }
}

function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password.trim(), salt, 64).toString('hex');
  return `scrypt:${salt}:${derived}`;
}

function verifyPasswordHash(password: string, storedHash: string): { valid: boolean; needsRehash: boolean } {
  if (!storedHash) return { valid: false, needsRehash: false };
  const cleanPassword = password.trim();

  if (storedHash.startsWith('scrypt:')) {
    const parts = storedHash.split(':');
    if (parts.length !== 3) return { valid: false, needsRehash: false };
    const [, salt, hexHash] = parts;
    const derived = crypto.scryptSync(cleanPassword, salt, 64);
    const storedBuf = Buffer.from(hexHash, 'hex');
    const valid = derived.length === storedBuf.length && crypto.timingSafeEqual(derived, storedBuf);
    return { valid, needsRehash: false };
  }

  // Legacy unsalted SHA-256 support with transparent upgrade on login
  const legacyHash = crypto.createHash('sha256').update(cleanPassword).digest('hex');
  const bufA = Buffer.from(legacyHash, 'utf-8');
  const bufB = Buffer.from(storedHash, 'utf-8');
  const valid = bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB);
  return { valid, needsRehash: valid };
}

function readLocalUsers(): any[] {
  if (inMemoryUsersCache !== null) return inMemoryUsersCache;
  try {
    ensureUsersFile();
    if (fs.existsSync(USERS_FILE_PATH)) {
      const data = fs.readFileSync(USERS_FILE_PATH, 'utf-8');
      inMemoryUsersCache = JSON.parse(data) || [];
      return inMemoryUsersCache!;
    }
  } catch {
    // ignore
  }
  return [];
}

function saveLocalUsers(users: any[]): void {
  inMemoryUsersCache = users;
  try {
    ensureUsersFile();
    fs.writeFileSync(USERS_FILE_PATH, JSON.stringify(users, null, 2), 'utf-8');
  } catch {
    // Read-only filesystem in cloud deployment
  }
}

// GET /api/auth — Verify customer token & return profile
export async function GET(request: Request) {
  try {
    const authHeader = request.headers.get('Authorization');
    const token = authHeader?.startsWith('Bearer ') ? authHeader.substring(7) : null;

    if (!token) {
      return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
    }

    const decoded = verifyJwt(token);
    if (!decoded || decoded.role !== 'customer') {
      return NextResponse.json({ success: false, error: 'Invalid or expired token' }, { status: 401 });
    }

    let user: any = null;
    if (process.env.DATABASE_URL && prisma) {
      try {
        user = await prisma.user.findFirst({
          where: {
            OR: [
              ...(decoded.sub ? [{ id: String(decoded.sub) }] : []),
              ...(decoded.email ? [{ email: String(decoded.email).toLowerCase() }] : []),
            ],
          },
          select: { id: true, name: true, email: true, phone: true },
        });
      } catch (err) {
        console.warn('Prisma auth GET notice:', err);
      }
    }

    if (!user) {
      const localUsers = readLocalUsers();
      user = localUsers.find((u: any) => u.id === decoded.sub || u.email === decoded.email);
    }

    if (!user) {
      return NextResponse.json({ success: false, error: 'User not found' }, { status: 404 });
    }

    return NextResponse.json({
      success: true,
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        phone: user.phone,
        role: 'customer',
      },
    });
  } catch {
    return NextResponse.json({ success: false, error: 'Auth check failed' }, { status: 500 });
  }
}

// POST /api/auth — Register, Login, Forgot Password, Reset Password
export async function POST(request: Request) {
  try {
    const body = await request.json();
    const action = body.action || new URL(request.url).searchParams.get('action') || 'login';
    const hasDb = Boolean(process.env.DATABASE_URL && prisma);

    // 1. REGISTER / SIGN UP
    if (action === 'register' || action === 'signup') {
      const { name, email, phone, password } = body;

      if (!name || !email || !password) {
        return NextResponse.json(
          { success: false, error: 'Name, email, and password are required' },
          { status: 400 }
        );
      }

      const cleanEmail = email.trim().toLowerCase();
      const cleanPhone = phone ? phone.trim().replace(/[^0-9]/g, '') : '';
      const pwdHash = hashPassword(password);
      const newUserId = `usr_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;

      if (hasDb) {
        const existing = await prisma.user.findUnique({ where: { email: cleanEmail } });
        if (existing) {
          return NextResponse.json(
            { success: false, error: 'An account with this email already exists. Please sign in.' },
            { status: 409 }
          );
        }

        const created = await prisma.user.create({
          data: {
            id: newUserId,
            name: name.trim(),
            email: cleanEmail,
            phone: cleanPhone,
            passwordHash: pwdHash,
          },
          select: { id: true, name: true, email: true, phone: true },
        });

        const token = signJwt({
          sub: created.id,
          email: created.email,
          name: created.name,
          role: 'customer',
          exp: Math.floor(Date.now() / 1000) + 30 * 24 * 60 * 60,
        });

        return NextResponse.json({
          success: true,
          message: 'Account created successfully! Welcome to AABHA CLOTHING.',
          token,
          user: { ...created, role: 'customer' },
        });
      }

      const users = readLocalUsers();
      if (users.some((u: any) => u.email.toLowerCase() === cleanEmail)) {
        return NextResponse.json(
          { success: false, error: 'An account with this email already exists. Please sign in.' },
          { status: 409 }
        );
      }
      const newUser = {
        id: newUserId,
        name: name.trim(),
        email: cleanEmail,
        phone: cleanPhone,
        passwordHash: pwdHash,
        resetToken: null,
        resetTokenExpiry: null,
        createdAt: new Date().toISOString(),
      };
      users.push(newUser);
      saveLocalUsers(users);

      const token = signJwt({
        sub: newUser.id,
        email: newUser.email,
        name: newUser.name,
        role: 'customer',
        exp: Math.floor(Date.now() / 1000) + 30 * 24 * 60 * 60,
      });

      return NextResponse.json({
        success: true,
        message: 'Account created successfully! Welcome to AABHA CLOTHING.',
        token,
        user: {
          id: newUser.id,
          name: newUser.name,
          email: newUser.email,
          phone: newUser.phone,
          role: 'customer',
        },
      });
    }

    // 2. LOGIN / SIGN IN
    if (action === 'login' || action === 'signin') {
      const { email, password } = body;

      if (!email || !password) {
        return NextResponse.json(
          { success: false, error: 'Email and password are required' },
          { status: 400 }
        );
      }

      const cleanEmail = email.trim().toLowerCase();

      if (hasDb) {
        const user = await prisma.user.findUnique({ where: { email: cleanEmail } });
        const check = user
          ? verifyPasswordHash(password, user.passwordHash)
          : { valid: false, needsRehash: false };

        if (!user || !check.valid) {
          return NextResponse.json(
            { success: false, error: 'Incorrect email or password. Please try again.' },
            { status: 401 }
          );
        }

        if (check.needsRehash) {
          await prisma.user.update({
            where: { id: user.id },
            data: { passwordHash: hashPassword(password) },
          });
        }

        const token = signJwt({
          sub: user.id,
          email: user.email,
          name: user.name,
          role: 'customer',
          exp: Math.floor(Date.now() / 1000) + 30 * 24 * 60 * 60,
        });

        return NextResponse.json({
          success: true,
          message: `Welcome back, ${user.name}!`,
          token,
          user: {
            id: user.id,
            name: user.name,
            email: user.email,
            phone: user.phone,
            role: 'customer',
          },
        });
      }

      const users = readLocalUsers();
      const userIdx = users.findIndex((u: any) => u.email.toLowerCase() === cleanEmail);
      const user = userIdx !== -1 ? users[userIdx] : null;
      const check = user
        ? verifyPasswordHash(password, user.passwordHash)
        : { valid: false, needsRehash: false };

      if (!user || !check.valid) {
        return NextResponse.json(
          { success: false, error: 'Incorrect email or password. Please try again.' },
          { status: 401 }
        );
      }

      if (check.needsRehash) {
        users[userIdx].passwordHash = hashPassword(password);
        saveLocalUsers(users);
      }

      const token = signJwt({
        sub: user.id,
        email: user.email,
        name: user.name,
        role: 'customer',
        exp: Math.floor(Date.now() / 1000) + 30 * 24 * 60 * 60,
      });

      return NextResponse.json({
        success: true,
        message: `Welcome back, ${user.name}!`,
        token,
        user: {
          id: user.id,
          name: user.name,
          email: user.email,
          phone: user.phone,
          role: 'customer',
        },
      });
    }

    // 3. FORGOT PASSWORD (Request OTP / Reset Code)
    if (action === 'forgot_password' || action === 'forgot-password') {
      const { email } = body;
      if (!email) {
        return NextResponse.json({ success: false, error: 'Email is required' }, { status: 400 });
      }

      const cleanEmail = email.trim().toLowerCase();
      const resetCode = crypto.randomInt(100000, 1000000).toString();
      const expiryDate = new Date(Date.now() + 15 * 60 * 1000);

      if (hasDb) {
        const user = await prisma.user.findUnique({ where: { email: cleanEmail } });
        if (!user) {
          return NextResponse.json({
            success: true,
            message: 'If an account exists with this email, a 6-digit reset code has been sent.',
          });
        }

        await prisma.user.update({
          where: { id: user.id },
          data: { resetToken: resetCode, resetTokenExpiry: expiryDate },
        });

        await sendEmail({
          to: cleanEmail,
          subject: 'AABHA CLOTHING — Your Password Reset Verification Code',
          html: generatePasswordResetHtml({ name: user.name, code: resetCode }),
        }).catch((err) => console.warn('Password reset email error:', err));

        return NextResponse.json({
          success: true,
          message: `If an account exists with ${cleanEmail}, a password reset code has been sent.`,
          ...(process.env.NODE_ENV === 'test' ? { demoCode: resetCode } : {}),
        });
      }

      const users = readLocalUsers();
      const userIndex = users.findIndex((u: any) => u.email.toLowerCase() === cleanEmail);
      if (userIndex === -1) {
        return NextResponse.json({
          success: true,
          message: 'If an account exists with this email, a 6-digit reset code has been generated.',
        });
      }

      users[userIndex].resetToken = resetCode;
      users[userIndex].resetTokenExpiry = expiryDate.getTime();
      saveLocalUsers(users);

      await sendEmail({
        to: cleanEmail,
        subject: 'AABHA CLOTHING — Your Password Reset Verification Code',
        html: generatePasswordResetHtml({ name: users[userIndex].name, code: resetCode }),
      }).catch((err) => console.warn('Password reset email error:', err));

      return NextResponse.json({
        success: true,
        message: `If an account exists with ${cleanEmail}, a password reset code has been sent.`,
        ...(process.env.NODE_ENV === 'test' ? { demoCode: resetCode } : {}),
      });
    }

    // 4. RESET PASSWORD (Verify Code & Set New Password)
    if (action === 'reset_password' || action === 'reset-password') {
      const { email, code, newPassword } = body;

      if (!email || !code || !newPassword) {
        return NextResponse.json(
          { success: false, error: 'Email, reset code, and new password are required' },
          { status: 400 }
        );
      }

      const cleanEmail = email.trim().toLowerCase();

      if (hasDb) {
        const user = await prisma.user.findUnique({ where: { email: cleanEmail } });
        if (!user) {
          return NextResponse.json({ success: false, error: 'Account not found' }, { status: 404 });
        }

        if (!user.resetToken || user.resetToken !== code.trim()) {
          return NextResponse.json(
            { success: false, error: 'Invalid or incorrect reset code' },
            { status: 400 }
          );
        }

        if (user.resetTokenExpiry && Date.now() > new Date(user.resetTokenExpiry).getTime()) {
          return NextResponse.json(
            { success: false, error: 'Reset code has expired. Please request a new one.' },
            { status: 400 }
          );
        }

        await prisma.user.update({
          where: { id: user.id },
          data: {
            passwordHash: hashPassword(newPassword),
            resetToken: null,
            resetTokenExpiry: null,
          },
        });

        return NextResponse.json({
          success: true,
          message: 'Password reset successfully! You can now sign in with your new password.',
        });
      }

      const users = readLocalUsers();
      const userIndex = users.findIndex((u: any) => u.email.toLowerCase() === cleanEmail);
      if (userIndex === -1) {
        return NextResponse.json({ success: false, error: 'Account not found' }, { status: 404 });
      }

      const user = users[userIndex];
      if (!user.resetToken || user.resetToken !== code.trim()) {
        return NextResponse.json(
          { success: false, error: 'Invalid or incorrect reset code' },
          { status: 400 }
        );
      }

      if (user.resetTokenExpiry && Date.now() > Number(user.resetTokenExpiry)) {
        return NextResponse.json(
          { success: false, error: 'Reset code has expired. Please request a new one.' },
          { status: 400 }
        );
      }

      users[userIndex].passwordHash = hashPassword(newPassword);
      users[userIndex].resetToken = null;
      users[userIndex].resetTokenExpiry = null;
      saveLocalUsers(users);

      return NextResponse.json({
        success: true,
        message: 'Password reset successfully! You can now sign in with your new password.',
      });
    }

    return NextResponse.json({ success: false, error: 'Invalid auth action' }, { status: 400 });
  } catch (error) {
    console.error('Customer auth error:', error);
    return NextResponse.json({ success: false, error: 'Authentication request failed' }, { status: 500 });
  }
}
