# Ravenote HTTP / WebSocket API

All JSON. Auth = `corvo_session` httpOnly cookie (set by sign-in). Types live in `packages/shared/src`.
Errors: `{ "error": string, "code"?: string }` with 4xx/5xx.

## Auth & profile
| Method | Path | Body → Response |
|---|---|---|
| POST | /api/auth/email/start | `{email}` → `{ok:true, devCode?}` (devCode only when `CORVO_DEV_LOGIN=1`; otherwise the code is emailed via SMTP or printed in the server log) |
| POST | /api/auth/email/verify | `{email, code}` → `MeDTO` |
| GET | /api/auth/google/start | redirect to Google (needs Google BYOK client configured) |
| GET | /api/auth/google/callback | OAuth callback (sign-in and/or Calendar connect) |
| POST | /api/auth/logout | → `{ok}` |
| GET | /api/auth/providers | → `{email:true, google:boolean}` |
| GET | /api/me | → `MeDTO` (401 when signed out) |
| PATCH | /api/me | `{name?, username?, locale?, theme?, timezone?, defaultAgentId?, onboarded?}` → `MeDTO` |
| DELETE | /api/me | delete account + data |

## Voiceprint
| GET | /api/voiceprints | → `{voiceprints: VoiceprintDTO[], voiceprint /* newest */, max: 5}` |
| POST | /api/voiceprints/enroll | `{consent:true, sampleRate:16000, samples: string[] /* base64 PCM16LE mono */, language?: "zh-TW"|"en", replaceId?}` → `{voiceprint}`; one per language (re-recording a language replaces it) |
| DELETE | /api/voiceprints/:id | delete one voiceprint |
| DELETE | /api/voiceprints | withdraw consent + delete all |
| WS | /ws/enroll?language= | reading guide: send `{"type":"passage","index":n}` then PCM16 frames; receives `{"type":"ready","mode":"asr"|"simulated"}` and `{"type":"heard","text"}` |
| GET | /api/search?q= | → `SearchResultsDTO` (meetings by title/objective/transcript with snippet, projects by name) |
| GET | /api/auth/methods | → `SignInMethodsDTO` |
| GET | /api/sessions | → `SessionDTO[]` |
| DELETE | /api/sessions/:id | sign out one other device |
| POST | /api/sessions/revoke-others | sign out every other device |
| PATCH | /api/me | also `jobTitle`, `referralSource`, `avatarUrl` (data URL ≤ ~500 KB or null), `prefs` (partial `UserPrefs`, merged) |

## Workspace (RBAC: owner/admin/member/viewer)
| GET | /api/workspace/members | → `MemberDTO[]` |
| PATCH | /api/workspace/members/:userId | `{role}` (admin+) |
| DELETE | /api/workspace/members/:userId | (admin+) |
| GET/POST | /api/workspace/invites | `{email, role}` → `InviteDTO` (admin+) |
| DELETE | /api/workspace/invites/:id | |
| PATCH | /api/workspace | `{name}` (owner) |

## Friends (their voiceprints can label them in your meetings)
| GET | /api/friends | → `FriendDTO[]` |
| POST | /api/friends | `{username}` sends request |
| POST | /api/friends/:userId/accept | |
| DELETE | /api/friends/:userId | unfriend / decline |

## Agents (AI roles)
| GET | /api/agents | → `AgentDTO[]` (built-ins: general, sales, meeting) |
| POST | /api/agents | `{name, description, systemPrompt, cardTypes}` → `AgentDTO` (member+) |
| PATCH/DELETE | /api/agents/:id | custom only |

## Projects & knowledge
| GET | /api/projects | → `ProjectDTO[]` |
| POST | /api/projects | `{name, objective}` → `ProjectDTO` |
| GET | /api/projects/:id | → `{project: ProjectDTO, meetings: MeetingSummaryDTO[], files: KnowledgeFileDTO[]}` |
| PATCH/DELETE | /api/projects/:id | |
| POST | /api/projects/:id/files | `{name, mime, text}` (text extracted in browser) → `KnowledgeFileDTO` |
| POST | /api/projects/:id/summary | → `ProjectDTO` (LLM roll-up of meeting summaries) |
| DELETE | /api/files/:id | |

## Meetings
| GET | /api/meetings?projectId=&q=&limit= | → `MeetingSummaryDTO[]` |
| POST | /api/meetings | `CreateMeetingInput` → `MeetingDTO` |
| GET/PATCH/DELETE | /api/meetings/:id | `MeetingDTO` |
| GET | /api/meetings/:id/transcript | → `{segments: SegmentDTO[], speakers: SpeakerAssignment[], cards: CardDTO[]}` |
| POST | /api/meetings/:id/files | `{name, mime, text}` → `KnowledgeFileDTO` |
| POST | /api/meetings/:id/speakers | `{speakerLabel, userId?, name?, role?}` → `SpeakerAssignment[]` (meeting-scoped correction) |
| GET | /api/meetings/:id/report | → `ReportDTO` |
| POST | /api/meetings/:id/report | `{focus?}` → `ReportDTO` (status "generating"; poll GET) |
| POST | /api/meetings/:id/report/restore | `{versionId}` → `ReportDTO` |
| PATCH | /api/followups/:id | `{done}` |
| GET | /api/meetings/:id/export.md?sections=summary,review,transcript · /export.docx | file download |
| GET/POST | /api/meetings/:id/shares | POST `{sections: ShareSection[] /* + "cards" */, expiresDays: 7\|30\|90\|null (default 30)}` → `ShareLinkDTO`; the shared content is frozen at creation |
| DELETE | /api/shares/:id | revoke |
| GET | /api/public/shares/:token | no auth → `{title, startedAt, durationMs, sections, summary?, review?, followups?, stats?, segments?, cards?, agentName, projectName, snapshotAt}`; 404 after expiry |
| POST | /api/meetings/:id/google/participants | import participant names from Google Meet REST API |

## Settings / BYOK
| GET | /api/settings/providers | → `ProvidersResponse` (secrets masked) |
| PUT | /api/settings/providers/:id | `{values}`; empty secret keeps the stored one, `"__clear__"` clears (admin+) |
| POST | /api/settings/providers/:id/test | → `TestResultDTO` |
| PATCH | /api/settings/workspace | `Partial<WorkspaceSettingsDTO>` (admin+) |
| GET/POST/DELETE | /api/vocabulary[/:id] | `{term}` |
| GET/POST/DELETE | /api/mcp/tokens[/:id] | POST `{name}` → `McpTokenDTO` incl. `token` once |
| GET | /api/usage | → `UsageDTO` |
| GET | /api/google/status | → `{configured, connected, email}` |
| GET | /api/google/connect | redirect (Calendar + Meet read scopes) |
| DELETE | /api/google | disconnect |
| GET | /api/google/events | → `CalendarEventDTO[]` (next 7 days) |

## MCP (read-only)
`POST /mcp` — JSON-RPC 2.0 (MCP Streamable HTTP, JSON responses), `Authorization: Bearer <token>`.
Tools: `list_meetings`, `get_meeting`, `get_transcript`, `get_report`, `list_projects`, `search_transcripts`.

## Realtime
`GET /ws/meetings/:id` (WebSocket, cookie auth). See `packages/shared/src/realtime.ts`.
