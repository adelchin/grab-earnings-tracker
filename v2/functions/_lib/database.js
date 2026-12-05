import { HttpError } from "./http.js";

export function requireDatabase(context) {
  if (!context.env.EARNINGS_DB) {
    throw new HttpError(503, "database_unavailable", "The earnings database is not configured.");
  }
  return context.env.EARNINGS_DB;
}

export async function databaseOperation(operation) {
  try {
    return await operation();
  } catch (error) {
    console.error("[api] database operation failed", error?.name || "Error");
    throw new HttpError(503, "database_unavailable", "The database request failed. Please retry.");
  }
}

export async function first(db, sql, ...values) {
  return databaseOperation(() => db.prepare(sql).bind(...values).first());
}

export async function all(db, sql, ...values) {
  return databaseOperation(async () => {
    const result = await db.prepare(sql).bind(...values).all();
    return result.results || [];
  });
}

export async function batch(db, statements) {
  return databaseOperation(() => db.batch(statements));
}
