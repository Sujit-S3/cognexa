import type { AuditLogRecord } from '../domain/types'
import { createAuditLog, type RecordAuditEventInput } from '../repositories/misc'

export type { RecordAuditEventInput }

export async function recordAuditEvent(input: RecordAuditEventInput): Promise<AuditLogRecord> {
  return createAuditLog(input)
}
