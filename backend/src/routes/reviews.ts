import express, { Response } from 'express';
import { prisma } from '../db';
import { authenticateToken, AuthenticatedRequest } from '../middleware/auth';
import { validate, reviewSchema } from '../middleware/validate';
import { generalLimiter } from '../middleware/rateLimiter';

const router = express.Router();

async function recomputeHospitalRating(tx: any, hospitalId: string) {
  const agg = await tx.hospitalReview.aggregate({
    where: { hospitalId },
    _avg: { rating: true },
    _count: { id: true },
  });
  const reviewCount = agg._count.id || 0;
  const averageRating =
    reviewCount > 0 && agg._avg.rating !== null
      ? Number(agg._avg.rating.toFixed(2))
      : 0;

  await tx.hospital.update({
    where: { id: hospitalId },
    data: {
      rating: averageRating,
      reviewCount,
      ratingSource: reviewCount > 0 ? 'PULSE_REVIEWS' : null,
    },
  });

  return { averageRating, reviewCount };
}

// Get reviews for a hospital (bounded pagination)
router.get('/:hospitalId/reviews', async (req, res: Response) => {
  try {
    const { hospitalId } = req.params;
    const rawPage = parseInt(String(req.query.page || '1'), 10);
    const rawLimit = parseInt(String(req.query.limit || '10'), 10);
    const page = Number.isFinite(rawPage) && rawPage >= 1 ? rawPage : 1;
    const limit = Number.isFinite(rawLimit) ? Math.min(50, Math.max(1, rawLimit)) : 10;
    const skip = (page - 1) * limit;

    const [reviews, total] = await Promise.all([
      prisma.hospitalReview.findMany({
        where: { hospitalId },
        include: {
          user: {
            select: { name: true, avatar: true },
          },
        },
        orderBy: { createdAt: 'desc' },
        skip,
        take: limit,
      }),
      prisma.hospitalReview.count({ where: { hospitalId } }),
    ]);

    res.json({
      reviews,
      pagination: {
        total,
        page,
        limit,
        pages: Math.ceil(total / limit),
      },
    });
  } catch {
    res.status(500).json({ message: 'Failed to fetch reviews' });
  }
});

// Get authenticated user's own review independently of public review pagination
router.get('/:hospitalId/reviews/me', authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { hospitalId } = req.params;
    const userId = req.user!.id;
    const review = await prisma.hospitalReview.findFirst({
      where: { hospitalId, userId },
      include: {
        user: { select: { name: true, avatar: true } },
      },
    });
    return res.json({ review: review || null });
  } catch {
    return res.status(500).json({ message: 'Failed to fetch your review' });
  }
});

// Post a review (concurrency-safe via parent Hospital row lock + @@unique([hospitalId, userId]))
router.post('/:hospitalId/reviews', generalLimiter, authenticateToken, validate(reviewSchema), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { hospitalId } = req.params;
    const { rating, reviewText } = req.body;
    const userId = req.user!.id;

    const result = await prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM "Hospital" WHERE "id" = ${hospitalId} FOR UPDATE;
      `;
      if (!locked || locked.length === 0) {
        const err: any = new Error('Hospital not found');
        err.statusCode = 404;
        throw err;
      }

      const existing = await tx.hospitalReview.findFirst({
        where: { hospitalId, userId },
        select: { id: true },
      });
      if (existing) {
        const err: any = new Error('You have already reviewed this hospital');
        err.statusCode = 409;
        throw err;
      }

      const newReview = await tx.hospitalReview.create({
        data: { rating, reviewText, hospitalId, userId },
        include: { user: { select: { name: true, avatar: true } } },
      });

      const stats = await recomputeHospitalRating(tx, hospitalId);
      return { newReview, ...stats };
    });

    return res.status(201).json({
      ...result.newReview,
      averageRating: result.averageRating,
      reviewCount: result.reviewCount,
    });
  } catch (error: any) {
    if (error?.statusCode === 404) {
      return res.status(404).json({ message: 'Hospital not found' });
    }
    if (error?.statusCode === 409 || error?.code === 'P2002') {
      return res.status(409).json({ message: 'You have already reviewed this hospital' });
    }
    return res.status(500).json({ message: 'Failed to submit review' });
  }
});

// Edit authenticated user's own review (concurrency-safe)
router.put('/:hospitalId/reviews/me', generalLimiter, authenticateToken, validate(reviewSchema), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { hospitalId } = req.params;
    const { rating, reviewText } = req.body;
    const userId = req.user!.id;

    const result = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM "Hospital" WHERE "id" = ${hospitalId} FOR UPDATE;
      `;

      const existing = await tx.hospitalReview.findFirst({
        where: { hospitalId, userId },
        select: { id: true },
      });
      if (!existing) {
        const err: any = new Error('Review not found');
        err.statusCode = 404;
        throw err;
      }

      const updatedReview = await tx.hospitalReview.update({
        where: { id: existing.id },
        data: { rating, reviewText },
        include: { user: { select: { name: true, avatar: true } } },
      });

      const stats = await recomputeHospitalRating(tx, hospitalId);
      return { updatedReview, ...stats };
    });

    return res.json({
      ...result.updatedReview,
      averageRating: result.averageRating,
      reviewCount: result.reviewCount,
    });
  } catch (error: any) {
    if (error?.statusCode === 404) {
      return res.status(404).json({ message: 'Review not found' });
    }
    return res.status(500).json({ message: 'Failed to update review' });
  }
});

// Delete authenticated user's own review (concurrency-safe)
router.delete('/:hospitalId/reviews/me', generalLimiter, authenticateToken, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { hospitalId } = req.params;
    const userId = req.user!.id;

    const stats = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM "Hospital" WHERE "id" = ${hospitalId} FOR UPDATE;
      `;

      const existing = await tx.hospitalReview.findFirst({
        where: { hospitalId, userId },
        select: { id: true },
      });
      if (!existing) {
        const err: any = new Error('Review not found');
        err.statusCode = 404;
        throw err;
      }

      await tx.hospitalReview.delete({ where: { id: existing.id } });
      return recomputeHospitalRating(tx, hospitalId);
    });

    return res.json({ message: 'Review deleted', ...stats });
  } catch (error: any) {
    if (error?.statusCode === 404) {
      return res.status(404).json({ message: 'Review not found' });
    }
    return res.status(500).json({ message: 'Failed to delete review' });
  }
});

export default router;
