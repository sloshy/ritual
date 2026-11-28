import { readAuditLog, type AuditEntry } from '../audit-log'

/** `GET /api/audit-log` body: the newest entries. */
export type AuditLogResponse = { success: true; entries: AuditEntry[] }

export async function handleGetAuditLog(req: Request): Promise<Response> {
  const url = new URL(req.url)
  const limitStr = url.searchParams.get('limit')
  const limit = limitStr ? Math.min(Math.max(parseInt(limitStr, 10) || 100, 1), 1000) : 100

  const entries = await readAuditLog(limit)
  const body: AuditLogResponse = { success: true, entries }
  return Response.json(body)
}
