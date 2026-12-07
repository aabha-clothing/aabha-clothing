import { NextResponse } from 'next/server';
import { revalidatePath } from 'next/cache';
import fs from 'fs';
import path from 'path';
import { prisma } from '../../../lib/db';
import { isAuthorizedAdmin } from '../../../lib/auth-guard';

export interface StoredReview {
  id: string;
  productId: string;
  productName?: string;
  author: string;
  sizePurchased: string;
  rating: number;
  date: string;
  title: string;
  comment: string;
  createdAt: string;
}

const REVIEWS_FILE_PATH = path.join(process.cwd(), 'data', 'reviews.json');
let inMemoryReviewsCache: StoredReview[] | null = null;

function ensureReviewsFile(): void {
  try {
    const dir = path.join(process.cwd(), 'data');
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    if (!fs.existsSync(REVIEWS_FILE_PATH)) {
      fs.writeFileSync(REVIEWS_FILE_PATH, JSON.stringify([], null, 2), 'utf-8');
    }
  } catch {
    // Read-only filesystem
  }
}

function readLocalReviews(): StoredReview[] {
  if (inMemoryReviewsCache !== null) return inMemoryReviewsCache;
  try {
    ensureReviewsFile();
    if (fs.existsSync(REVIEWS_FILE_PATH)) {
      inMemoryReviewsCache = JSON.parse(fs.readFileSync(REVIEWS_FILE_PATH, 'utf-8')) || [];
      return inMemoryReviewsCache!;
    }
  } catch {
    // ignore
  }
  return [];
}

function saveLocalReviews(reviews: StoredReview[]): void {
  inMemoryReviewsCache = reviews;
  try {
    ensureReviewsFile();
    fs.writeFileSync(REVIEWS_FILE_PATH, JSON.stringify(reviews, null, 2), 'utf-8');
  } catch {
    // Read-only filesystem
  }
}

// GET /api/reviews — List reviews (Storefront by productId or All for Admin)
export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const productId = searchParams.get('productId');

    let reviews: StoredReview[];
    if (process.env.DATABASE_URL && prisma) {
      const rows = await prisma.review.findMany({
        ...(productId ? { where: { productId } } : {}),
        orderBy: { createdAt: 'desc' },
      });
      reviews = rows.map((r) => ({
        id: r.id,
        productId: r.productId,
        productName: r.productName,
        author: r.author,
        sizePurchased: r.sizePurchased,
        rating: r.rating,
        date: r.date,
        title: r.title,
        comment: r.comment,
        createdAt: r.createdAt.toISOString(),
      }));
    } else {
      const all = [...readLocalReviews()].sort(
        (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
      );
      reviews = productId ? all.filter((r) => r.productId === productId) : all;
    }

    if (productId) {
      return NextResponse.json({ success: true, reviews });
    }

    return NextResponse.json({
      success: true,
      reviews,
      totalCount: reviews.length,
    });
  } catch {
    return NextResponse.json(
      { success: false, error: 'Failed to fetch reviews' },
      { status: 500 }
    );
  }
}

// POST /api/reviews — Submit verified patron review
export async function POST(request: Request) {
  try {
    const body = await request.json();
    const { productId, productName, author, sizePurchased, rating, title, comment } = body;

    if (!productId || !author || !comment) {
      return NextResponse.json(
        { success: false, error: 'Product ID, author name, and review comment are required' },
        { status: 400 }
      );
    }

    const numericRating = Math.max(1, Math.min(5, Number(rating) || 5));

    const newReview: StoredReview = {
      id: `rev_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
      productId: productId.trim(),
      productName: productName?.trim() || 'Silhouette',
      author: author.trim(),
      sizePurchased: sizePurchased || 'M',
      rating: numericRating,
      date: new Date().toLocaleDateString('en-US', { month: 'long', year: 'numeric' }),
      title: title?.trim() || 'Verified Patron Experience',
      comment: comment.trim(),
      createdAt: new Date().toISOString(),
    };

    if (process.env.DATABASE_URL && prisma) {
      await prisma.review.create({
        data: {
          id: newReview.id,
          productId: newReview.productId,
          productName: newReview.productName || 'Silhouette',
          author: newReview.author,
          sizePurchased: newReview.sizePurchased,
          rating: newReview.rating,
          date: newReview.date,
          title: newReview.title,
          comment: newReview.comment,
        },
      });
    } else {
      const reviews = readLocalReviews();
      reviews.unshift(newReview);
      saveLocalReviews(reviews);
    }

    return NextResponse.json({
      success: true,
      message: 'Thank you. Your verified patron review has been recorded.',
      review: newReview,
    });
  } catch (error) {
    console.error('Submit review error:', error);
    return NextResponse.json(
      { success: false, error: 'Failed to record review' },
      { status: 500 }
    );
  }
}

// DELETE /api/reviews — Moderate / Delete review (Admin Only)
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
      return NextResponse.json({ success: false, error: 'Review ID is required' }, { status: 400 });
    }

    if (process.env.DATABASE_URL && prisma) {
      await prisma.review.deleteMany({ where: { id } });
      return NextResponse.json({ success: true, message: 'Review removed successfully' });
    }

    const reviews = readLocalReviews();
    const filtered = reviews.filter((r) => r.id !== id);
    saveLocalReviews(filtered);

    return NextResponse.json({ success: true, message: 'Review removed successfully' });
  } catch {
    return NextResponse.json({ success: false, error: 'Failed to delete review' }, { status: 500 });
  }
}
