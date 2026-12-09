import { get as idbGet, set as idbSet, del as idbDel } from 'idb-keyval'
import { exportProjectJson, parseProjectFile } from './exchange'
import { fileNameFor } from './folderSync'
import type { Project } from '../types'

const CONFIG_KEY = 'busmap.github'
const SUFFIX = '.busmap.json'

export interface GitHubConfig {
  owner: string
  repo: string
  /** Empty means the repository's default branch. */
  branch: string
  /** Optional subfolder inside the repo (no leading/trailing slash). */
  path: string
  /** Personal Access Token — kept on this device only, never put in share URLs. */
  token: string
}

export const EMPTY_GITHUB_CONFIG: GitHubConfig = {
  owner: '',
  repo: '',
  branch: '',
  path: '',
  token: '',
}

export interface SharedRepoRef {
  owner: string
  repo: string
  branch?: string
  path?: string
  projectId?: string
}

export interface GitHubRepoInfo {
  private: boolean
  canWrite: boolean
  defaultBranch: string
}

export interface RemoteEntry {
  name: string
  path: string
  sha: string
  size: number
  downloadUrl: string | null
}

export class GitHubError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export function isGitHubConfigured(cfg: GitHubConfig): boolean {
  return Boolean(cfg.owner.trim() && cfg.repo.trim() && cfg.token.trim())
}

export function normalizeRepoPath(path: string): string {
  return path.trim().replace(/^\/+|\/+$/g, '')
}

function joinRepoPath(dir: string, name: string): string {
  const clean = normalizeRepoPath(dir)
  return clean ? `${clean}/${name}` : name
}

function encodePathSegments(path: string): string {
  return path
    .split('/')
    .filter(Boolean)
    .map((segment) => encodeURIComponent(segment))
    .join('/')
}

export function toBase64(text: string): string {
  const bytes = new TextEncoder().encode(text)
  let bin = ''
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  }
  return btoa(bin)
}

export function fromBase64(base64: string): string {
  const clean = base64.replace(/\s/g, '')
  const raw = atob(clean)
  const bytes = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i)
  return new TextDecoder().decode(bytes)
}

interface ApiRef {
  owner: string
  repo: string
  branch?: string
  path?: string
  token?: string
}

async function ghFetch(
  ref: ApiRef,
  endpoint: string,
  init: RequestInit = {},
): Promise<Response> {
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    ...(init.body ? { 'Content-Type': 'application/json' } : {}),
    ...(init.headers as Record<string, string> | undefined),
  }
  if (ref.token) headers.Authorization = `Bearer ${ref.token}`
  return fetch(
    `https://api.github.com/repos/${encodeURIComponent(ref.owner)}/${encodeURIComponent(ref.repo)}${endpoint}`,
    {
      ...init,
      cache: 'no-store',
      headers,
    },
  )
}

async function throwApiError(res: Response): Promise<never> {
  let msg = res.statusText
  try {
    const body = (await res.json()) as { message?: string }
    if (body.message) msg = body.message
  } catch {
    // Non-JSON error body.
  }
  throw new GitHubError(res.status, `GitHub ${res.status}: ${msg}`)
}

function refQuery(branch?: string): string {
  const trimmed = branch?.trim()
  return trimmed ? `?ref=${encodeURIComponent(trimmed)}` : ''
}

export async function fetchRepoInfo(cfg: ApiRef): Promise<GitHubRepoInfo> {
  const res = await ghFetch(cfg, '')
  if (!res.ok) await throwApiError(res)
  const json = (await res.json()) as {
    private: boolean
    default_branch: string
    permissions?: { push?: boolean }
  }
  return {
    private: json.private,
    canWrite: Boolean(json.permissions?.push),
    defaultBranch: json.default_branch,
  }
}

export async function listBusmapFiles(ref: ApiRef): Promise<RemoteEntry[]> {
  const dir = normalizeRepoPath(ref.path ?? '')
  const suffix = dir ? `/contents/${encodePathSegments(dir)}` : '/contents'
  const res = await ghFetch(ref, `${suffix}${refQuery(ref.branch)}`)
  if (res.status === 404) return []
  if (!res.ok) await throwApiError(res)
  const json = (await res.json()) as
    | {
        name: string
        path: string
        sha: string
        size: number
        type: string
        download_url?: string | null
      }[]
    | Record<string, unknown>
  if (!Array.isArray(json)) return []
  return json
    .filter((item) => item.type === 'file' && item.name.endsWith(SUFFIX))
    .map((item) => ({
      name: item.name,
      path: item.path,
      sha: item.sha,
      size: item.size,
      downloadUrl: item.download_url ?? null,
    }))
}

export async function readRemoteFile(
  ref: ApiRef,
  entry: RemoteEntry,
): Promise<string> {
  // Public view-only mode has no token; raw.githubusercontent.com avoids API
  // rate limits and supports files over 1 MB directly.
  if (!ref.token && entry.downloadUrl) {
    const raw = await fetch(entry.downloadUrl, { cache: 'no-store' })
    if (raw.ok) return raw.text()
  }
  const encoded = encodePathSegments(entry.path)
  const res = await ghFetch(ref, `/contents/${encoded}${refQuery(ref.branch)}`, {
    headers: { Accept: 'application/vnd.github.object+json' },
  })
  if (!res.ok) await throwApiError(res)
  const json = (await res.json()) as {
    sha: string
    content?: string
    encoding?: string
    size: number
  }
  if (json.encoding === 'base64' && (json.content || json.size === 0)) {
    return fromBase64(json.content ?? '')
  }
  // Files over 1 MB omit inline content; fetch the git blob instead.
  const blob = await ghFetch(ref, `/git/blobs/${json.sha}`)
  if (!blob.ok) await throwApiError(blob)
  const blobJson = (await blob.json()) as { content: string }
  return fromBase64(blobJson.content)
}

async function putRemoteFile(
  cfg: GitHubConfig,
  filePath: string,
  text: string,
  sha: string | undefined,
  message: string,
): Promise<void> {
  const res = await ghFetch(cfg, `/contents/${encodePathSegments(filePath)}`, {
    method: 'PUT',
    body: JSON.stringify({
      message,
      content: toBase64(text),
      ...(sha ? { sha } : {}),
      ...(cfg.branch.trim() ? { branch: cfg.branch.trim() } : {}),
    }),
  })
  if (!res.ok) await throwApiError(res)
}

async function deleteRemoteFile(
  cfg: GitHubConfig,
  filePath: string,
  sha: string,
  message: string,
): Promise<void> {
  const res = await ghFetch(cfg, `/contents/${encodePathSegments(filePath)}`, {
    method: 'DELETE',
    body: JSON.stringify({
      message,
      sha,
      ...(cfg.branch.trim() ? { branch: cfg.branch.trim() } : {}),
    }),
  })
  if (!res.ok && res.status !== 404) await throwApiError(res)
}

export interface GitHubPushResult {
  pushed: number
  unchanged: number
}

/**
 * Push every project as its own `.busmap.json` file. Unchanged files are
 * skipped so commits stay quiet, and renamed projects clean up their old file.
 */
export async function pushProjectsToGitHub(
  cfg: GitHubConfig,
  projects: Project[],
): Promise<GitHubPushResult> {
  if (!isGitHubConfigured(cfg)) {
    throw new Error('Set repository owner, name and token before pushing.')
  }
  const existing = await listBusmapFiles(cfg)
  const byName = new Map(existing.map((entry) => [entry.name, entry]))
  let pushed = 0
  let unchanged = 0

  for (const project of projects) {
    const fileName = fileNameFor(project)
    const targetPath = joinRepoPath(cfg.path, fileName)
    const content = exportProjectJson(project)
    const exact = byName.get(fileName)

    if (exact) {
      const current = await readRemoteFile(cfg, exact)
      if (current === content) {
        unchanged += 1
        continue
      }
      await putRemoteFile(
        cfg,
        targetPath,
        content,
        exact.sha,
        `Update ${project.name}`,
      )
      pushed += 1
    } else {
      await putRemoteFile(
        cfg,
        targetPath,
        content,
        undefined,
        `Sync ${project.name}`,
      )
      pushed += 1
      // Clean up previous file if the project was renamed.
      const idSuffix = `-${project.id}${SUFFIX}`
      for (const entry of existing) {
        if (entry.name !== fileName && entry.name.endsWith(idSuffix)) {
          await deleteRemoteFile(
            cfg,
            entry.path,
            entry.sha,
            `Rename ${entry.name} to ${fileName}`,
          )
        }
      }
    }
  }

  return { pushed, unchanged }
}

export interface GitHubPullResult {
  projects: Project[]
  warnings: string[]
}

/** Pull every `.busmap.json` file from the configured repository folder. */
export async function pullProjectsFromGitHub(
  ref: ApiRef,
): Promise<GitHubPullResult> {
  const entries = await listBusmapFiles(ref)
  const projects: Project[] = []
  const warnings: string[] = []

  const contents = await Promise.all(
    entries.map(async (entry) => ({
      entry,
      text: await readRemoteFile(ref, entry),
    })),
  )

  for (const { entry, text } of contents) {
    const parsed = parseProjectFile(text)
    if (!parsed.ok) {
      warnings.push(`${entry.name}: ${parsed.errors[0]}`)
      continue
    }
    projects.push(parsed.project)
    warnings.push(...parsed.warnings.map((msg) => `${entry.name}: ${msg}`))
  }

  return { projects, warnings }
}

/** Build a view-only share link (never includes the token). */
export function buildShareUrl(
  cfg: Pick<GitHubConfig, 'owner' | 'repo' | 'branch' | 'path'>,
  projectId?: string,
  baseUrl?: string,
): string {
  const base =
    baseUrl ??
    (typeof window !== 'undefined'
      ? `${window.location.origin}${window.location.pathname}`
      : 'https://example.com/')
  const url = new URL(base)
  url.search = ''
  url.searchParams.set('gh', `${cfg.owner.trim()}/${cfg.repo.trim()}`)
  const branch = cfg.branch.trim()
  if (branch) url.searchParams.set('ref', branch)
  const path = normalizeRepoPath(cfg.path)
  if (path) url.searchParams.set('path', path)
  if (projectId) url.searchParams.set('project', projectId)
  return url.toString()
}

/** Parse `?gh=owner/repo[&ref=...][&path=...][&project=...]` from a query string. */
export function parseShareUrl(search: string): SharedRepoRef | null {
  const params = new URLSearchParams(search)
  const gh = params.get('gh')?.trim()
  if (!gh) return null
  const parts = gh.split('/').filter(Boolean)
  if (parts.length !== 2) return null
  const [owner, repo] = parts
  const branch = params.get('ref')?.trim() || undefined
  const path = normalizeRepoPath(params.get('path') ?? '') || undefined
  const projectId = params.get('project')?.trim() || undefined
  return { owner, repo, branch, path, projectId }
}

export async function loadGitHubConfig(): Promise<GitHubConfig> {
  if (typeof indexedDB === 'undefined') return EMPTY_GITHUB_CONFIG
  try {
    const stored = await idbGet<Partial<GitHubConfig>>(CONFIG_KEY)
    if (!stored || typeof stored !== 'object') return EMPTY_GITHUB_CONFIG
    return {
      owner: typeof stored.owner === 'string' ? stored.owner : '',
      repo: typeof stored.repo === 'string' ? stored.repo : '',
      branch: typeof stored.branch === 'string' ? stored.branch : '',
      path: typeof stored.path === 'string' ? stored.path : '',
      token: typeof stored.token === 'string' ? stored.token : '',
    }
  } catch {
    return EMPTY_GITHUB_CONFIG
  }
}

export async function saveGitHubConfig(cfg: GitHubConfig): Promise<void> {
  if (typeof indexedDB === 'undefined') return
  try {
    await idbSet(CONFIG_KEY, cfg)
  } catch (error) {
    console.error('Failed to save GitHub config', error)
  }
}

export async function clearGitHubConfig(): Promise<void> {
  if (typeof indexedDB === 'undefined') return
  try {
    await idbDel(CONFIG_KEY)
  } catch (error) {
    console.error('Failed to clear GitHub config', error)
  }
}
