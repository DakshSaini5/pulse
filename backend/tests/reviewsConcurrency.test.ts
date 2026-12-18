import dotenv from 'dotenv';
dotenv.config();
import express from 'express';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import reviewsRouter from '../src/routes/reviews';
import { prisma } from '../src/db';

const app = express();
app.use(express.json());
app.use('/api/hospitals', reviewsRouter);

const JWT_SECRET = process.env.JWT_SECRET || 'pulse-super-secret-jwt-key-dev-only';

describe('PT-018 Concurrency-Safe Hospital Reviews API (Isolated PostgreSQL)', () => {
  const userAId = 'rev-test-user-a';
  const userBId = 'rev-test-user-b';
  const hospitalId = 'rev-test-hospital-1';
  let tokenA = '';
  let tokenB = '';

  beforeAll(async () => {
    await prisma.hospitalReview.deleteMany({ where: { hospitalId } });
    await prisma.hospital.deleteMany({ where: { id: hospitalId } });
    await prisma.user.deleteMany({ where: { id: { in: [userAId, userBId] } } });

    await prisma.user.createMany({
      data: [
        { id: userAId, email: 'reva@pulse.local', name: 'Rev A', passwordHash: 'x', role: 'USER' },
        { id: userBId, email: 'revb@pulse.local', name: 'Rev B', passwordHash: 'x', role: 'USER' },
      ],
    });
    await prisma.hospital.create({
      data: {
        id: hospitalId,
        name: 'Review Integrity Test Hospital',
        address: 'Sector 10 Dwarka, New Delhi',
        latitude: 28.583,
        longitude: 77.08,
        rating: 0,
        reviewCount: 0,
      },
    });
    tokenA = jwt.sign({ id: userAId, email: 'reva@pulse.local', role: 'USER', v: 1, purpose: 'access' }, JWT_SECRET, { expiresIn: '15m' });
    tokenB = jwt.sign({ id: userBId, email: 'revb@pulse.local', role: 'USER', v: 1, purpose: 'access' }, JWT_SECRET, { expiresIn: '15m' });
  });

  afterAll(async () => {
    await prisma.hospitalReview.deleteMany({ where: { hospitalId } });
    await prisma.hospital.deleteMany({ where: { id: hospitalId } });
    await prisma.user.deleteMany({ where: { id: { in: [userAId, userBId] } } });
  });

  it('prevents duplicate concurrent reviews from the same user via FOR UPDATE + @@unique', async () => {
    const [r1, r2] = await Promise.all([
      request(app)
        .post(`/api/hospitals/${hospitalId}/reviews`)
        .set('Authorization', `Bearer ${tokenA}`)
        .send({ rating: 4, reviewText: 'Clean wards and attentive doctors throughout the visit.' }),
      request(app)
        .post(`/api/hospitals/${hospitalId}/reviews`)
        .set('Authorization', `Bearer ${tokenA}`)
        .send({ rating: 5, reviewText: 'Second concurrent submission should be rejected cleanly.' }),
    ]);
    const statuses = [r1.status, r2.status].sort();
    expect(statuses).toEqual([201, 409]);

    const h = await prisma.hospital.findUnique({ where: { id: hospitalId } });
    expect(h?.reviewCount).toBe(1);
    expect(h?.ratingSource).toBe('PULSE_REVIEWS');
  });

  it('aggregates concurrent reviews, supports GET/PUT/DELETE /me, and resets unrated cleanly', async () => {
    const postB = await request(app)
      .post(`/api/hospitals/${hospitalId}/reviews`)
      .set('Authorization', `Bearer ${tokenB}`)
      .send({ rating: 2, reviewText: 'Long waiting times at registration desk this morning.' });
    expect(postB.status).toBe(201);
    expect(postB.body.reviewCount).toBe(2);

    const mineA = await request(app)
      .get(`/api/hospitals/${hospitalId}/reviews/me`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(mineA.status).toBe(200);
    expect(mineA.body.review).not.toBeNull();

    const updA = await request(app)
      .put(`/api/hospitals/${hospitalId}/reviews/me`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ rating: 4, reviewText: 'Updated review text confirming clean environment.' });
    expect(updA.status).toBe(200);
    expect(updA.body.averageRating).toBe(3); // (4 + 2) / 2
    expect(updA.body.reviewCount).toBe(2);

    const delA = await request(app)
      .delete(`/api/hospitals/${hospitalId}/reviews/me`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(delA.status).toBe(200);
    expect(delA.body.averageRating).toBe(2);
    expect(delA.body.reviewCount).toBe(1);

    const delB = await request(app)
      .delete(`/api/hospitals/${hospitalId}/reviews/me`)
      .set('Authorization', `Bearer ${tokenB}`);
    expect(delB.status).toBe(200);
    expect(delB.body.averageRating).toBe(0);
    expect(delB.body.reviewCount).toBe(0);

    const h = await prisma.hospital.findUnique({ where: { id: hospitalId } });
    expect(h?.rating).toBe(0);
    expect(h?.reviewCount).toBe(0);
    expect(h?.ratingSource).toBeNull();
  });
});
