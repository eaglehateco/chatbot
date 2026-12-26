import { describe, expect, it } from 'vitest';
import {
  formatInfraCheckReport,
  isSemverAtLeast,
  parseRedisDbIndex,
  parseRedisInfoVersion,
  runInfraCheck,
  sanitizeUrl,
} from './infra-check';

describe('infra-check helpers', () => {
  it('sanitizeUrl loại bỏ hoàn toàn username/password', () => {
    expect(sanitizeUrl('postgres://postgres:MySecretPass@127.0.0.1:5432/postgres')).toBe(
      'postgres://127.0.0.1:5432/postgres',
    );
    expect(sanitizeUrl('redis://:RedisSecret@127.0.0.1:6379/15')).toBe('redis://127.0.0.1:6379/15');
  });

  it('parseRedisDbIndex đọc đúng chỉ số DB', () => {
    expect(parseRedisDbIndex('redis://127.0.0.1:6379/0')).toBe(0);
    expect(parseRedisDbIndex('redis://127.0.0.1:6379/15')).toBe(15);
    expect(parseRedisDbIndex('redis://127.0.0.1:6379')).toBe(0);
    expect(parseRedisDbIndex('redis://127.0.0.1:6379/abc')).toBeNull();
  });

  it('isSemverAtLeast so sánh phiên bản pgvector chính xác', () => {
    expect(isSemverAtLeast('0.7.0', 0, 7)).toBe(true);
    expect(isSemverAtLeast('0.8.1', 0, 7)).toBe(true);
    expect(isSemverAtLeast('1.0.0', 0, 7)).toBe(true);
    expect(isSemverAtLeast('0.6.2', 0, 7)).toBe(false);
  });

  it('parseRedisInfoVersion trích redis_version từ INFO server', () => {
    expect(parseRedisInfoVersion('# Server\r\nredis_version:7.2.4\r\nos:Linux\r\n')).toBe('7.2.4');
    expect(parseRedisInfoVersion('no version here')).toBeNull();
  });

  it('runInfraCheck trả về ok=false khi thiếu biến môi trường và không lộ mật khẩu', async () => {
    const summary = await runInfraCheck({
      LOCAL_PG_SUPERUSER_URL: 'postgres://postgres:SUPER_SECRET_PASS@127.0.0.1:5432/postgres',
    });
    expect(summary.ok).toBe(false);
    const report = formatInfraCheckReport(summary);
    expect(report).toContain('[THIẾU]');
    expect(report).not.toContain('SUPER_SECRET_PASS');
  });
});
