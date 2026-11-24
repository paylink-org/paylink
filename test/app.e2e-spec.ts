import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { DataSource } from 'typeorm';
import { AppModule } from './../src/app.module.js';

describe('Application readiness (PostgreSQL required)', () => {
  let app: INestApplication<App>;
  let database: DataSource;

  beforeAll(async () => {
    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    await app.init();
    database = app.get(DataSource);
  });

  it('/ (GET)', () => {
    return request(app.getHttpServer())
      .get('/')
      .expect(200)
      .expect('Hello World!');
  });

  it('reports database readiness, connection loss, and recovery', async () => {
    const healthy = await request(app.getHttpServer())
      .get('/health')
      .expect(200);
    expect(healthy.body).toMatchObject({
      status: 'ok',
      details: { database: { status: 'up' } },
    });
    await database.destroy();
    try {
      const unhealthy = await request(app.getHttpServer())
        .get('/health')
        .expect(503);
      expect(unhealthy.body).toMatchObject({
        status: 'error',
        details: { database: { status: 'down' } },
      });
      expect(unhealthy.text).not.toContain(process.env.DB_PASSWORD!);
      expect(unhealthy.text).not.toContain('Driver not Connected');
    } finally {
      await database.initialize();
    }
    await request(app.getHttpServer()).get('/health').expect(200);
  });

  it('closes the database connection on application shutdown', async () => {
    await app.close();
    expect(database.isInitialized).toBe(false);
  });

  afterAll(async () => {
    if (app) await app.close();
  });
});
