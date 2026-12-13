import { createHash, timingSafeEqual } from "node:crypto";
import { eq } from "drizzle-orm";
import type { NextFunction, Request, Response } from "express";
import jwt, { type JwtPayload } from "jsonwebtoken";
import { verifyToken } from "../config/auth.js";
import { db } from "../config/database.js";
import { users } from "../models/authSchema.js";

const OWNER_EMAIL = process.env.OWNER_EMAIL || "";
const PORTFOLIO_JWT_SECRET = process.env.PORTFOLIO_JWT_SECRET;

export interface AuthenticatedUser {
	id: number | string;
	email: string;
	name: string;
	isOwner: boolean;
}

declare global {
	namespace Express {
		interface Request {
			user?: AuthenticatedUser;
		}
	}
}

function getTokenFromHeader(req: Request): string | null {
	const authHeader = req.headers.authorization;
	if (!authHeader?.startsWith("Bearer ")) {
		return null;
	}
	return authHeader.substring(7);
}

async function getAuthenticatedUser(
	req: Request,
): Promise<AuthenticatedUser | null> {
	try {
		const token = getTokenFromHeader(req);
		if (!token) return null;

		const payload = verifyToken(token);
		if (!payload) return null;

		// Verify user still exists
		const [user] = await db
			.select({
				id: users.id,
				email: users.email,
				name: users.name,
			})
			.from(users)
			.where(eq(users.id, payload.userId))
			.limit(1);

		if (!user) return null;

		return {
			id: user.id,
			email: user.email,
			name: user.name,
			isOwner: user.email === OWNER_EMAIL,
		};
	} catch (error) {
		console.error("Error verifying token:", error);
		return null;
	}
}

function getOwnerFromPortfolioToken(req: Request): AuthenticatedUser | null {
	if (!PORTFOLIO_JWT_SECRET) return null;

	const token = getTokenFromHeader(req);
	if (!token) return null;

	try {
		const decoded = jwt.verify(token, PORTFOLIO_JWT_SECRET) as JwtPayload;
		const email = typeof decoded.email === "string" ? decoded.email : "";
		const id = typeof decoded.id === "string" ? decoded.id : "portfolio-owner";

		if (!email || email !== OWNER_EMAIL) return null;

		return {
			id,
			email,
			name: "Portfolio Owner",
			isOwner: true,
		};
	} catch {
		return null;
	}
}

// Owner publish key: a long-lived secret for scripts (the owner's publishing
// tool) that can't do the interactive login. Only its SHA-256 lives on the
// server (PUBLISH_KEY_SHA256, 64 hex chars); keys look like "bpk_<random>".
const PUBLISH_KEY_PREFIX = "bpk_";

async function getOwnerFromPublishKey(
	req: Request,
): Promise<AuthenticatedUser | null> {
	const expectedHex = (process.env.PUBLISH_KEY_SHA256 || "")
		.trim()
		.toLowerCase();
	if (!/^[0-9a-f]{64}$/.test(expectedHex) || !OWNER_EMAIL) return null;

	const token = getTokenFromHeader(req);
	if (!token?.startsWith(PUBLISH_KEY_PREFIX)) return null;

	const actual = createHash("sha256").update(token).digest();
	if (!timingSafeEqual(actual, Buffer.from(expectedHex, "hex"))) return null;

	const [owner] = await db
		.select({ id: users.id, email: users.email, name: users.name })
		.from(users)
		.where(eq(users.email, OWNER_EMAIL))
		.limit(1);
	if (!owner) return null;

	return { id: owner.id, email: owner.email, name: owner.name, isOwner: true };
}

export async function requireAuth(
	req: Request,
	res: Response,
	next: NextFunction,
): Promise<void> {
	try {
		const user = await getAuthenticatedUser(req);
		if (!user) {
			res.status(401).json({ success: false, error: "Unauthorized" });
			return;
		}
		req.user = user;
		next();
	} catch (error) {
		console.error("Auth middleware error:", error);
		res.status(500).json({ success: false, error: "Internal server error" });
	}
}

export async function requireOwner(
	req: Request,
	res: Response,
	next: NextFunction,
): Promise<void> {
	try {
		const user = await getAuthenticatedUser(req);
		if (user) {
			if (!user.isOwner) {
				res
					.status(403)
					.json({ success: false, error: "Forbidden - Owner access required" });
				return;
			}
			req.user = user;
			next();
			return;
		}

		const portfolioOwner = getOwnerFromPortfolioToken(req);
		if (portfolioOwner) {
			req.user = portfolioOwner;
			next();
			return;
		}

		const publishOwner = await getOwnerFromPublishKey(req);
		if (publishOwner) {
			req.user = publishOwner;
			next();
			return;
		}

		res.status(401).json({ success: false, error: "Unauthorized" });
	} catch (error) {
		console.error("Auth middleware error:", error);
		res.status(500).json({ success: false, error: "Internal server error" });
	}
}

export async function optionalAuth(
	req: Request,
	_res: Response,
	next: NextFunction,
): Promise<void> {
	try {
		const user = await getAuthenticatedUser(req);
		if (user) {
			req.user = user;
		}
		next();
	} catch (error) {
		console.error("Optional auth middleware error:", error);
		next();
	}
}
