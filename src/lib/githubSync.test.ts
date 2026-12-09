import { afterEach, describe, expect, it, vi } from 'vitest'
import { createProject } from './project'
import { createNode } from './nodes'
import { exportProjectJson } from './exchange'
import { fileNameFor } from './folderSync'
import {
  buildShareUrl,
  fromBase64,
  parseShareUrl,
  pullProjectsFromGitHub,
  pushProjectsToGitHub,
  toBase64,
  type GitHubConfig,
} from './githubSync'

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

const CFG: GitHubConfig = {
  owner: 'alice',
  repo: 'maps',
  branch: 'main',
  path: 'networks',
  token: 'ghp_secret_token',
}

describe('githubSync', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('round-trips UTF-8 strings through base64', () => {
    const sample = 'Deák Ferenc tér — Őrs vezér tere 🚌'
    expect(fromBase64(toBase64(sample))).toBe(sample)
  })

  it('builds and parses share URLs without ever including the token', () => {
    const url = buildShareUrl(CFG, 'prj_123', 'https://alice.github.io/busmap/')
    expect(url).not.toContain('ghp_secret_token')
    expect(url).toContain('gh=alice%2Fmaps')
    expect(url).toContain('ref=main')
    expect(url).toContain('path=networks')
    expect(url).toContain('project=prj_123')

    const parsed = parseShareUrl(new URL(url).search)
    expect(parsed).toEqual({
      owner: 'alice',
      repo: 'maps',
      branch: 'main',
      path: 'networks',
      projectId: 'prj_123',
    })
  })

  it('ignores malformed or missing share params', () => {
    expect(parseShareUrl('')).toBeNull()
    expect(parseShareUrl('?gh=onlyone')).toBeNull()
    expect(parseShareUrl('?gh=a/b/c')).toBeNull()
  })

  it('pushes new projects, skips unchanged ones, and cleans up renamed files', async () => {
    const p1 = createProject('Budapest')
    const p2 = createProject('Szeged New')
    const p1Json = exportProjectJson(p1)
    const p1Name = fileNameFor(p1)
    const p2OldName = `szeged-old-${p2.id}.busmap.json`

    const calls: { url: string; method: string }[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL, init?: RequestInit) => {
        const url = String(input)
        const method = init?.method ?? 'GET'
        calls.push({ url, method })

        if (method === 'GET' && url.includes('/contents/networks?ref=main')) {
          return jsonResponse([
            {
              name: p1Name,
              path: `networks/${p1Name}`,
              sha: 'sha-p1',
              size: p1Json.length,
              type: 'file',
              download_url: null,
            },
            {
              name: p2OldName,
              path: `networks/${p2OldName}`,
              sha: 'sha-p2-old',
              size: 100,
              type: 'file',
              download_url: null,
            },
          ])
        }
        if (method === 'GET' && url.includes(encodeURIComponent(p1Name))) {
          return jsonResponse({
            sha: 'sha-p1',
            encoding: 'base64',
            content: toBase64(p1Json),
            size: p1Json.length,
          })
        }
        if (method === 'PUT' || method === 'DELETE') {
          return jsonResponse({ content: { sha: 'sha-new' } })
        }
        return jsonResponse({ message: 'Unexpected' }, 404)
      }),
    )

    const result = await pushProjectsToGitHub(CFG, [p1, p2])
    expect(result).toEqual({ pushed: 1, unchanged: 1 })
    expect(
      calls.some(
        (call) =>
          call.method === 'PUT' &&
          call.url.includes(encodeURIComponent(fileNameFor(p2))),
      ),
    ).toBe(true)
    expect(
      calls.some(
        (call) =>
          call.method === 'DELETE' &&
          call.url.includes(encodeURIComponent(p2OldName)),
      ),
    ).toBe(true)
  })

  it('pulls projects anonymously in view-only mode via download_url', async () => {
    const p = createProject('Pécs')
    const stop = createNode('stop', 46.07, 18.23, 1)
    p.nodes[stop.id] = stop
    const json = exportProjectJson(p)
    const name = fileNameFor(p)

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL, init?: RequestInit) => {
        const url = String(input)
        const headers = (init?.headers ?? {}) as Record<string, string>
        expect(headers.Authorization).toBeUndefined()
        if (url.includes('api.github.com')) {
          return jsonResponse([
            {
              name,
              path: name,
              sha: 'sha-1',
              size: json.length,
              type: 'file',
              download_url: `https://raw.githubusercontent.com/alice/maps/main/${name}`,
            },
            {
              name: 'README.md',
              path: 'README.md',
              sha: 'sha-readme',
              size: 10,
              type: 'file',
              download_url: 'https://raw.githubusercontent.com/alice/maps/main/README.md',
            },
          ])
        }
        return new Response(json, { status: 200 })
      }),
    )

    const pulled = await pullProjectsFromGitHub({
      owner: 'alice',
      repo: 'maps',
    })
    expect(pulled.warnings).toEqual([])
    expect(pulled.projects).toHaveLength(1)
    expect(pulled.projects[0].id).toBe(p.id)
    expect(pulled.projects[0].name).toBe('Pécs')
  })
})
