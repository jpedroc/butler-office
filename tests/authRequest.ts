import supertest from "supertest";
import type { Express } from "express";

type Method = "get" | "post" | "put" | "patch" | "delete" | "head";

/**
 * supertest with the app's local auth token (auth is always on — tests pass the
 * token like any real client instead of disabling the check).
 */
export function request(app: Express) {
  const token = app.locals.butlerAuthToken as string;
  const st = supertest(app);
  const m = (method: Method) => (url: string) => st[method](url).set("Authorization", "Bearer " + token);
  return { get: m("get"), post: m("post"), put: m("put"), patch: m("patch"), delete: m("delete"), head: m("head") };
}

export default request;
