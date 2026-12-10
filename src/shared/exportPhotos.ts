// GDPR export (Art. 15 / 20): copies of the user's own evidence photos.
// The export JSON lists the photo records; this adds a time-limited download link for every photo still
// stored, so the person can save the images themselves. Links are signed for the caller's own files only
// (storage policy: owner-only read of <user id>/...), and expire.

export const PHOTO_LINK_TTL_SECONDS = 72 * 3600;

interface PhotoRow { storage_path?: unknown; evidence_deleted_at?: unknown; proof_id?: unknown; id?: unknown }

/** Paths of the photos still stored, each once, in a stable order. Deleted evidence and foreign paths are skipped. */
export function photoPathsFromExport(data: unknown, userId: string): string[] {
  const d = (data ?? {}) as { proofs?: PhotoRow[]; proof_photos?: PhotoRow[] };
  const deleted = new Set((d.proofs ?? []).filter((p) => p.evidence_deleted_at).map((p) => String(p.id)));
  const paths = [
    ...(d.proofs ?? []).filter((p) => !p.evidence_deleted_at).map((p) => p.storage_path),
    ...(d.proof_photos ?? []).filter((p) => !deleted.has(String(p.proof_id))).map((p) => p.storage_path),
  ];
  return [...new Set(paths.filter((p): p is string => typeof p === 'string' && p.startsWith(`${userId}/`)))].sort();
}

export interface PhotoLink { path: string; url: string | null; error?: string }

/** Adds the links section to the export without changing anything else in it. */
export function withPhotoLinks(data: unknown, links: PhotoLink[], now: Date) {
  return {
    ...(data as object),
    photo_downloads: {
      note: 'Download links for your evidence photos. Anyone with a link can open that photo until it expires, so keep this file private.',
      expires_at: new Date(now.getTime() + PHOTO_LINK_TTL_SECONDS * 1000).toISOString(),
      count: links.filter((l) => l.url).length,
      failed: links.filter((l) => !l.url).length,
      photos: links,
    },
  };
}
