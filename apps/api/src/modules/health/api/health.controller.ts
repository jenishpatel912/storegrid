import { Controller, Get, Inject, ServiceUnavailableException } from '@nestjs/common';
import { Pool } from 'pg';
import { Public } from '../../../common/public.decorator.js';
import { PG_POOL } from '../../../platform/database/database.module.js';

// Two separate checks, as load balancers and Kubernetes expect:
// - live:  "is the process running?"  If not, restart it.
// - ready: "can it serve requests?"   If not, stop sending it traffic, but do not restart it.
// The database is checked only in "ready": a database outage must not make every API
// instance restart at once, which would make the outage worse.
// Public: load balancers and Kubernetes call these without signing in.
@Public()
@Controller('health')
export class HealthController {
  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  @Get('live')
  live() {
    return { status: 'ok' };
  }

  @Get('ready')
  async ready() {
    try {
      await this.pool.query('SELECT 1');
      return { status: 'ok', checks: { database: 'up' } };
    } catch {
      throw new ServiceUnavailableException('The database is not reachable.');
    }
  }
}
