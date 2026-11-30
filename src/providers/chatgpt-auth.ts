/**
 * Sign in with ChatGPT (open-source flow): lets a ChatGPT Plus/Pro user run
 * tiny-agent on their plan instead of an API key.
 * See https://developers.openai.com/siwc/token-sharing-open-source/sign-in
 *
 * Credentials live in chatgpt-auth.json next to config.yaml (mode 0600). The file also
 * keeps this installation's host id and the issued client id, which OpenAI asks
 * clients to reuse for later sign-ins.
 */
import { spawn } from "node:child_process";
import { createHash, createPublicKey, type JsonWebKeyInput, randomBytes, randomUUID, verify } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { getConfigPath } from "../config/loader.js";

const ISSUER = "https://auth.openai.com";
const AUTHORIZE_URL = `${ISSUER}/api/accounts/authorize`;
const TOKEN_URL = `${ISSUER}/api/accounts/oauth/token`;
export const CHATGPT_RESOURCE = "https://api.openai.com/v1";
export const CHATGPT_USAGE_URL = "https://chatgpt.com/settings/usage";
const SCOPES = "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct";
const PLAN_SCOPE = "chatgpt.tokens.use.direct";
const CALLBACK_PATH = "/auth/callback";
const PREFERRED_PORT = 1455;
const SIGN_IN_TIMEOUT_MS = 5 * 60_000;
const REFRESH_MARGIN_MS = 60_000;

export interface ChatGPTAuth {
	hostId: string;
	clientId?: string;
	email?: string;
	subject?: string;
	idToken?: string;
	accessToken?: string;
	refreshToken?: string;
	/** Epoch milliseconds when the access token expires. */
	expiresAt?: number;
	scopes?: string[];
}

interface TokenResponse {
	id_token?: string;
	access_token?: string;
	refresh_token?: string;
	expires_in?: number;
	scope?: string;
}

interface OpenIdConfiguration {
	issuer: string;
	jwks_uri: string;
	revocation_endpoint?: string;
}

// Keep the sign-in next to the active config, so TINY_AGENT_CONFIG_YAML isolates it too.
const authPath = () => join(dirname(getConfigPath()), "chatgpt-auth.json");
const b64url = (bytes: Buffer) => bytes.toString("base64url");

function readAuth(): ChatGPTAuth {
	const path = authPath();
	if (!existsSync(path)) return { hostId: `urn:uuid:${randomUUID()}` };
	return JSON.parse(readFileSync(path, "utf-8")) as ChatGPTAuth;
}

function writeAuth(auth: ChatGPTAuth): void {
	const path = authPath();
	mkdirSync(dirname(path), { recursive: true });
	const tmp = `${path}.${process.pid}.tmp`;
	writeFileSync(tmp, `${JSON.stringify(auth, null, 2)}\n`, { mode: 0o600 });
	renameSync(tmp, path);
}

export function isChatGPTSignedIn(): boolean {
	return !!readAuth().refreshToken;
}

async function discovery(): Promise<OpenIdConfiguration> {
	const response = await fetch(`${ISSUER}/.well-known/openid-configuration`);
	if (!response.ok) throw new Error(`OpenAI discovery failed: HTTP ${response.status}`);
	return (await response.json()) as OpenIdConfiguration;
}

async function tokenRequest(params: Record<string, string>): Promise<TokenResponse> {
	const response = await fetch(TOKEN_URL, {
		method: "POST",
		headers: { "Content-Type": "application/x-www-form-urlencoded" },
		body: new URLSearchParams(params),
	});
	if (!response.ok) {
		const body = (await response.json().catch(() => ({}))) as { error?: string; error_description?: string };
		throw new Error(
			`ChatGPT token request failed: HTTP ${response.status} ${body.error ?? ""} ${body.error_description ?? ""}`.trim()
		);
	}
	return (await response.json()) as TokenResponse;
}

/** Verify the ID token's RS256 signature, issuer, audience, expiry, and nonce. */
async function verifyIdToken(
	idToken: string,
	clientId: string,
	nonce: string
): Promise<{ sub: string; email?: string }> {
	const [header, payload, signature] = idToken.split(".");
	if (!header || !payload || !signature) throw new Error("ChatGPT returned a malformed ID token.");
	const { alg, kid } = JSON.parse(Buffer.from(header, "base64url").toString()) as { alg?: string; kid?: string };
	const claims = JSON.parse(Buffer.from(payload, "base64url").toString()) as Record<string, unknown>;

	const config = await discovery();
	const jwks = (await (await fetch(config.jwks_uri)).json()) as {
		keys: Array<JsonWebKeyInput["key"] & { kid?: string }>;
	};
	const jwk = jwks.keys.find((k) => k.kid === kid);
	if (alg !== "RS256" || !jwk) throw new Error("ChatGPT ID token is signed with an unknown key.");
	const valid = verify(
		"sha256",
		Buffer.from(`${header}.${payload}`),
		createPublicKey({ key: jwk, format: "jwk" }),
		Buffer.from(signature, "base64url")
	);
	const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
	const expired = typeof claims.exp !== "number" || claims.exp * 1000 < Date.now();
	if (!valid || claims.iss !== config.issuer || !audiences.includes(clientId) || claims.nonce !== nonce || expired) {
		throw new Error("ChatGPT ID token failed verification. Please sign in again.");
	}
	return { sub: String(claims.sub), email: typeof claims.email === "string" ? claims.email : undefined };
}

function openBrowser(url: string): void {
	const [cmd, args] =
		process.platform === "darwin"
			? ["open", [url]]
			: process.platform === "win32"
				? ["cmd", ["/c", "start", "", url]]
				: ["xdg-open", [url]];
	const child = spawn(cmd, args, { detached: true, stdio: "ignore" });
	child.on("error", () => {});
	child.unref();
}

function listen(onCallback: (params: URLSearchParams) => void): ReturnType<typeof Bun.serve> {
	const options = {
		hostname: "127.0.0.1",
		fetch(req: Request) {
			const url = new URL(req.url);
			if (url.pathname !== CALLBACK_PATH) return new Response("Not found", { status: 404 });
			onCallback(url.searchParams);
			return new Response("tiny-agent: ChatGPT sign-in finished. You can close this tab.");
		},
	};
	try {
		return Bun.serve({ ...options, port: PREFERRED_PORT });
	} catch {
		// Only the port may change between sign-ins; scheme, host, and path stay fixed.
		return Bun.serve({ ...options, port: 0 });
	}
}

/** Run the browser sign-in and save the resulting credentials. */
export async function signInWithChatGPT(log: (message: string) => void = console.log): Promise<ChatGPTAuth> {
	const auth = readAuth();
	const state = b64url(randomBytes(32));
	const nonce = b64url(randomBytes(32));
	const verifier = b64url(randomBytes(32));
	const challenge = b64url(createHash("sha256").update(verifier).digest());

	let resolveCallback: (params: URLSearchParams) => void = () => {};
	const callback = new Promise<URLSearchParams>((resolve) => {
		resolveCallback = resolve;
	});
	const server = listen((params) => resolveCallback(params));
	const redirectUri = `http://127.0.0.1:${server.port}${CALLBACK_PATH}`;

	const query = new URLSearchParams({
		client_id: auth.clientId ?? "dynamic_agent_client",
		...(auth.clientId ? {} : { agent_name_hint: "tiny-agent" }),
		ext_agent_host_id: auth.hostId,
		...(auth.idToken ? { id_token_hint: auth.idToken } : {}),
		...(auth.email ? { login_hint: auth.email } : {}),
		response_type: "code",
		redirect_uri: redirectUri,
		scope: SCOPES,
		resource: CHATGPT_RESOURCE,
		state,
		nonce,
		code_challenge_method: "S256",
		code_challenge: challenge,
	});
	const url = `${AUTHORIZE_URL}?${query}`;
	openBrowser(url);
	// The URL can carry an ID token hint, so print it only for first-time sign-in.
	log(auth.idToken ? "Opened your browser to sign in to ChatGPT." : `Open this URL to sign in to ChatGPT:\n\n${url}\n`);

	let timer: ReturnType<typeof setTimeout> | undefined;
	const timeout = new Promise<never>((_, reject) => {
		timer = setTimeout(() => reject(new Error("ChatGPT sign-in timed out after 5 minutes.")), SIGN_IN_TIMEOUT_MS);
	});
	let params: URLSearchParams;
	try {
		params = await Promise.race([callback, timeout]);
	} finally {
		clearTimeout(timer);
		server.stop(true);
	}

	if (params.get("state") !== state) throw new Error("ChatGPT sign-in returned an unexpected state.");
	const error = params.get("error");
	if (error === "access_denied") throw new Error("ChatGPT sign-in was cancelled or plan use was not allowed.");
	if (error) throw new Error(`ChatGPT sign-in failed: ${error}`);

	const returnedClientId = params.get("client_id");
	if (auth.clientId && returnedClientId && returnedClientId !== auth.clientId) {
		throw new Error("ChatGPT returned a different client id than the saved registration.");
	}
	const clientId = auth.clientId ?? returnedClientId;
	const code = params.get("code");
	if (!clientId || !code) throw new Error("ChatGPT sign-in did not complete registration.");
	// Keep the issued client id even if the code exchange fails, so a retry does not register again.
	writeAuth({ ...auth, clientId });

	const tokens = await tokenRequest({
		grant_type: "authorization_code",
		client_id: clientId,
		code,
		code_verifier: verifier,
		redirect_uri: redirectUri,
		resource: CHATGPT_RESOURCE,
	});
	if (!tokens.id_token || !tokens.access_token) throw new Error("ChatGPT did not return tokens.");
	const identity = await verifyIdToken(tokens.id_token, clientId, nonce);
	if (auth.clientId && auth.subject && identity.sub !== auth.subject) {
		throw new Error("Signed in to a different ChatGPT account than the saved one.");
	}
	const scopes = (tokens.scope ?? params.get("scope") ?? "").split(" ").filter(Boolean);
	if (!scopes.includes(PLAN_SCOPE)) {
		throw new Error("ChatGPT plan use was not allowed for tiny-agent. Sign in again and allow plan use.");
	}

	const saved: ChatGPTAuth = {
		hostId: auth.hostId,
		clientId,
		email: identity.email,
		subject: identity.sub,
		idToken: tokens.id_token,
		accessToken: tokens.access_token,
		refreshToken: tokens.refresh_token,
		expiresAt: Date.now() + (tokens.expires_in ?? 3600) * 1000,
		scopes,
	};
	writeAuth(saved);
	return saved;
}

let refreshing: Promise<string> | undefined;

async function refresh(auth: ChatGPTAuth): Promise<string> {
	if (!auth.refreshToken || !auth.clientId) throw new Error("ChatGPT session expired. Run `tiny-agent login chatgpt`.");
	const tokens = await tokenRequest({
		grant_type: "refresh_token",
		client_id: auth.clientId,
		refresh_token: auth.refreshToken,
		resource: CHATGPT_RESOURCE,
	});
	if (!tokens.access_token) throw new Error("ChatGPT token refresh returned no access token.");
	writeAuth({
		...auth,
		accessToken: tokens.access_token,
		refreshToken: tokens.refresh_token ?? auth.refreshToken,
		expiresAt: Date.now() + (tokens.expires_in ?? 3600) * 1000,
		scopes: tokens.scope ? tokens.scope.split(" ") : auth.scopes,
	});
	return tokens.access_token;
}

/** Return a valid access token, refreshing it when it is about to expire. */
export async function getChatGPTAccessToken(): Promise<string> {
	const auth = readAuth();
	if (!auth.accessToken) throw new Error("Not signed in to ChatGPT. Run `tiny-agent login chatgpt`.");
	if ((auth.expiresAt ?? 0) - REFRESH_MARGIN_MS > Date.now()) return auth.accessToken;
	// The refresh token rotates, so two concurrent refreshes would invalidate each other.
	refreshing ??= refresh(auth).finally(() => {
		refreshing = undefined;
	});
	return refreshing;
}

/**
 * Revoke the session and clear the tokens. Keeps the host id and client
 * registration for a later sign-in. Returns whether revocation was confirmed.
 */
export async function signOutOfChatGPT(): Promise<boolean> {
	const auth = readAuth();
	let revoked = false;
	if (auth.refreshToken && auth.clientId) {
		try {
			const { revocation_endpoint } = await discovery();
			if (revocation_endpoint) {
				const response = await fetch(revocation_endpoint, {
					method: "POST",
					headers: { "Content-Type": "application/x-www-form-urlencoded" },
					body: new URLSearchParams({
						token: auth.refreshToken,
						token_type_hint: "refresh_token",
						client_id: auth.clientId,
					}),
				});
				revoked = response.ok;
			}
		} catch {
			revoked = false;
		}
	}
	writeAuth({ hostId: auth.hostId, clientId: auth.clientId, email: auth.email, subject: auth.subject });
	return revoked;
}
