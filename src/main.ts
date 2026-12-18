import { NestFactory } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { AppModule } from './app.module.js';
import { role } from './config/runtime.js';
import { setupOpenApi } from './openapi.js';

async function bootstrap() {
  if (role === 'notifications' || role === 'reconciliation') {
    const worker = await NestFactory.createApplicationContext(AppModule);
    worker.enableShutdownHooks();
    return;
  }
  const app = await NestFactory.create(AppModule, { rawBody: true });
  app.enableShutdownHooks();
  setupOpenApi(app);
  await app.listen(
    app.get(ConfigService).getOrThrow<number>('PORT'),
    '0.0.0.0',
  );
}
await bootstrap();
