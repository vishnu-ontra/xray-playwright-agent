/**
 * Minimal Xray Cloud client: authenticate with an API key and read Test steps via GraphQL.
 * Docs: https://docs.getxray.app/display/XRAYCLOUD/GraphQL+API
 */

export interface XrayStep {
  index: number;
  action: string;
  data: string;
  expected: string;
}

export interface XrayTest {
  key: string;
  issueId: string;
  summary: string;
  description: string;
  labels: string[];
  testType: string;
  steps: XrayStep[];
}

export interface XrayConfig {
  clientId: string;
  clientSecret: string;
  baseUrl?: string;
}

const DEFAULT_BASE_URL = 'https://xray.cloud.getxray.app';

export class XrayClient {
  private token: string | null = null;
  private readonly baseUrl: string;

  constructor(private readonly config: XrayConfig) {
    if (!config.clientId || !config.clientSecret) {
      throw new Error('Missing XRAY_CLIENT_ID or XRAY_CLIENT_SECRET (see .env.example).');
    }
    this.baseUrl = (config.baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, '');
  }

  static fromEnv(): XrayClient {
    return new XrayClient({
      clientId: process.env.XRAY_CLIENT_ID ?? '',
      clientSecret: process.env.XRAY_CLIENT_SECRET ?? '',
      baseUrl: process.env.XRAY_BASE_URL,
    });
  }

  private async authenticate(): Promise<string> {
    if (this.token) return this.token;
    const res = await fetch(`${this.baseUrl}/api/v2/authenticate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client_id: this.config.clientId, client_secret: this.config.clientSecret }),
    });
    if (!res.ok) {
      // Never echo the credentials; the status and body are enough to diagnose.
      throw new Error(`Xray authentication failed: HTTP ${res.status} ${await safeText(res)}`);
    }
    // The endpoint returns the JWT as a JSON string, e.g. "eyJ..."
    this.token = (await res.json()) as string;
    return this.token;
  }

  private async graphql<T>(query: string, variables: Record<string, unknown>): Promise<T> {
    const token = await this.authenticate();
    const res = await fetch(`${this.baseUrl}/api/v2/graphql`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ query, variables }),
    });
    if (!res.ok) throw new Error(`Xray GraphQL failed: HTTP ${res.status} ${await safeText(res)}`);
    const body = (await res.json()) as { data?: T; errors?: { message: string }[] };
    if (body.errors?.length) throw new Error(`Xray GraphQL errors: ${body.errors.map((e) => e.message).join('; ')}`);
    if (!body.data) throw new Error('Xray GraphQL returned no data.');
    return body.data;
  }

  /** Fetch one or more Tests by Jira key, with their manual steps. */
  async getTests(keys: string[]): Promise<XrayTest[]> {
    if (keys.length === 0) return [];
    for (const k of keys) {
      if (!/^[A-Z][A-Z0-9_]+-\d+$/.test(k)) throw new Error(`Not a valid Jira key: ${k}`);
    }
    const jql = `key in (${keys.join(',')})`;
    const query = `
      query GetTests($jql: String!, $limit: Int!) {
        getTests(jql: $jql, limit: $limit) {
          total
          results {
            issueId
            testType { name kind }
            steps { id action data result }
            jira(fields: ["key", "summary", "labels", "description"])
          }
        }
      }`;
    type Raw = {
      getTests: {
        total: number;
        results: {
          issueId: string;
          testType: { name: string; kind: string } | null;
          steps: { id: string; action: string | null; data: string | null; result: string | null }[] | null;
          jira: { key: string; summary?: string; labels?: string[]; description?: unknown };
        }[];
      };
    };
    const data = await this.graphql<Raw>(query, { jql, limit: Math.min(keys.length, 100) });
    const tests = data.getTests.results.map((r) => ({
      key: r.jira.key,
      issueId: r.issueId,
      summary: r.jira.summary ?? '',
      description: toPlainText(r.jira.description),
      labels: r.jira.labels ?? [],
      testType: r.testType?.name ?? 'Unknown',
      steps: (r.steps ?? []).map((s, i) => ({
        index: i + 1,
        action: cleanMarkup(s.action),
        data: cleanMarkup(s.data),
        expected: cleanMarkup(s.result),
      })),
    }));
    const missing = keys.filter((k) => !tests.some((t) => t.key === k));
    if (missing.length) {
      throw new Error(
        `Not found as Xray Tests: ${missing.join(', ')}. Check the key, that the issue type is mapped to Xray "Test", and that the API key's user can see the project.`,
      );
    }
    // Keep the caller's order.
    return keys.map((k) => tests.find((t) => t.key === k)!);
  }

  /**
   * Create (or update, if payload.testExecutionKey is set) a Test Execution from Xray JSON.
   * Docs: https://docs.getxray.app/display/XRAYCLOUD/Import+Execution+Results+-+REST+v2
   */
  async importExecution(payload: unknown): Promise<{ id: string; key: string; self: string }> {
    const token = await this.authenticate();
    const res = await fetch(`${this.baseUrl}/api/v2/import/execution`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(payload),
    });
    if (!res.ok) throw new Error(`Xray import failed: HTTP ${res.status} ${await safeText(res)}`);
    return (await res.json()) as { id: string; key: string; self: string };
  }

  async getTest(key: string): Promise<XrayTest> {
    return (await this.getTests([key]))[0];
  }
}

async function safeText(res: Response): Promise<string> {
  try {
    return (await res.text()).slice(0, 500);
  } catch {
    return '';
  }
}

/** Strip common Jira wiki / markdown markup so the model sees clean text. */
export function cleanMarkup(input: string | null | undefined): string {
  if (!input) return '';
  return input
    .replace(/\{(noformat|code)(:[^}]*)?\}/g, '')
    .replace(/\[([^|\]]+)\|([^\]]+)\]/g, '$1 ($2)') // [text|url]
    .replace(/(^|\s)[*_]([^*_\n]+)[*_](?=\s|$)/g, '$1$2') // *bold* / _italic_
    .replace(/\\\\/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .trim();
}

/** Jira descriptions can be ADF (Cloud v3) or plain strings. */
export function toPlainText(value: unknown): string {
  if (value == null) return '';
  if (typeof value === 'string') return cleanMarkup(value);
  const parts: string[] = [];
  const walk = (node: any) => {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'text' && typeof node.text === 'string') parts.push(node.text);
    if (Array.isArray(node.content)) {
      node.content.forEach(walk);
      if (node.type === 'paragraph' || node.type === 'heading') parts.push('\n');
    }
  };
  walk(value);
  return parts.join('').replace(/\n{2,}/g, '\n').trim();
}
