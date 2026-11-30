import { Controller, Get } from '@nestjs/common';
import { existsSync, readFileSync } from 'node:fs';

const revisionFile = new URL('./build-revision.txt', import.meta.url);
const revision = existsSync(revisionFile) ? readFileSync(revisionFile, 'utf8').trim() : null;

@Controller()
export class HealthController {
  @Get('health')
  health(): { status: 'ok' } {
    return { status: 'ok' };
  }

  @Get('version')
  version(): { service: 'wiki-arcana'; version: '0.1.0'; revision: string | null } {
    return { service: 'wiki-arcana', version: '0.1.0', revision };
  }
}

