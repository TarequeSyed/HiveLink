import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import ts from "typescript";
import { GENERATED_MARKER } from "./codegen.js";
import { httpShape, normalizePath, parseRef, schemaFor, TYPES_FILE, type ApprovedContract, type ContractSet, type Part } from "./contracts.js";
import type { Diagnostic } from "./diagnostics.js";

/**
 * Supported subset (documented in docs/phase5.md). A binding is a comment `@hivelink CON-n@v [part]`
 * directly above one of:
 *   - an interface, type alias, class or enum: its type is compared with the contract schema;
 *   - a function, or a const holding a function: its (awaited) return type is compared with the response;
 *   - a const with a type annotation: the variable's type is compared;
 *   - a route registration `x.get("/path", handler)` (get/post/put/patch/delete/head/options):
 *     method and path are compared, and the handler's return type with the response;
 *   - a `fetch(url, { method })` call: method and path are compared (consumer side).
 * Only bound code is checked. Private local variables are never named by a contract, so renaming them
 * cannot cause a violation.
 */

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const TAG = /@hivelink\s+(CON-\d{3,6}@\d{1,6})(?:\s+(response|request|errors))?/g;
const SKIP_DIRS = new Set(["node_modules", "dist", "build", "out", ".git", ".hivelink", ".next", "coverage"]);
const METHODS = new Set(["get", "post", "put", "patch", "delete", "head", "options"]);

export interface Binding {
  ref: string;
  part?: Part;
  file: string;
  line: number;
}

interface Site {
  file: string;
  line: number;
  column: number;
  node: ts.Node;
  contract: ApprovedContract;
  ref: string;
  /**
   * "declaration": a declared type (interface, alias, annotated return) must describe exactly the contract.
   * "value": an inferred type (what a handler actually returns) may be narrower, e.g. role: "admin" only.
   */
  mode?: "declaration" | "value";
}

function listFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      if (SKIP_DIRS.has(name)) continue;
      const p = join(dir, name);
      const st = statSync(p);
      if (st.isDirectory()) walk(p);
      else if (/\.(ts|tsx|mts|cts)$/.test(name) && !name.endsWith(".d.ts")) out.push(p);
    }
  };
  walk(root);
  return out;
}

function programFor(root: string): ts.Program {
  const cfgPath = join(root, "tsconfig.json");
  let fileNames: string[];
  let options: ts.CompilerOptions = { strict: true, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext, skipLibCheck: true, noEmit: true, jsx: ts.JsxEmit.Preserve };
  if (existsSync(cfgPath)) {
    const cfg = ts.readConfigFile(cfgPath, (p) => readFileSync(p, "utf8"));
    const parsed = ts.parseJsonConfigFileContent(cfg.config ?? {}, ts.sys, root);
    fileNames = parsed.fileNames;
    options = { ...parsed.options, noEmit: true, skipLibCheck: true };
  } else fileNames = listFiles(root);
  const types = join(root, TYPES_FILE);
  if (existsSync(types) && !fileNames.some((f) => resolve(f) === resolve(types))) fileNames.push(types);
  return ts.createProgram({ rootNames: fileNames, options });
}

export interface TypeError {
  /** Line-independent identity, so the same error can be matched across merges. */
  key: string;
  file: string;
  line: number;
  code: number;
  message: string;
}

/** Type errors in a project (compiler only; nothing is executed). Undefined when there is no TypeScript. */
export function typeErrors(root: string): TypeError[] | undefined {
  if (!existsSync(join(root, "tsconfig.json")) && listFiles(root).length === 0) return undefined;
  const program = programFor(root);
  const rootAbs = resolve(root);
  const out: TypeError[] = [];
  for (const d of ts.getPreEmitDiagnostics(program)) {
    if (d.category !== ts.DiagnosticCategory.Error) continue;
    const message = ts.flattenDiagnosticMessageText(d.messageText, " ");
    if (!d.file || d.start === undefined) {
      out.push({ key: `global|${d.code}|${message}`, file: "", line: 0, code: d.code, message });
      continue;
    }
    const abs = resolve(d.file.fileName);
    if (!abs.startsWith(rootAbs + sep) || abs.includes(`${sep}node_modules${sep}`)) continue;
    const file = relative(rootAbs, abs).split(sep).join("/");
    out.push({ key: `${file}|${d.code}|${message}`, file, line: d.file.getLineAndCharacterOfPosition(d.start).line + 1, code: d.code, message });
  }
  return out;
}

export interface TsResult {
  diagnostics: Diagnostic[];
  bindings: Binding[];
  filesScanned: number;
}

export function checkTypeScript(root: string, set: ContractSet): TsResult {
  const program = programFor(root);
  const checker = program.getTypeChecker();
  const diagnostics: Diagnostic[] = [];
  const bindings: Binding[] = [];
  let filesScanned = 0;
  const rootAbs = resolve(root);

  for (const sf of program.getSourceFiles()) {
    const abs = resolve(sf.fileName);
    if (sf.isDeclarationFile || !abs.startsWith(rootAbs + sep) || abs.includes(`${sep}node_modules${sep}`)) continue;
    filesScanned++;
    const file = relative(rootAbs, abs).split(sep).join("/");
    if (sf.text.startsWith(GENERATED_MARKER)) continue;
    const seen = new Set<number>();

    const visit = (node: ts.Node) => {
      const ranges = ts.getLeadingCommentRanges(sf.text, node.getFullStart()) ?? [];
      for (const r of ranges) {
        if (seen.has(r.pos)) continue;
        const text = sf.text.slice(r.pos, r.end);
        TAG.lastIndex = 0;
        let m: RegExpExecArray | null;
        while ((m = TAG.exec(text))) {
          seen.add(r.pos);
          const ref = m[1]!;
          const part = m[2] as Part | undefined;
          const pos = sf.getLineAndCharacterOfPosition(node.getStart(sf));
          bindings.push({ ref, ...(part ? { part } : {}), file, line: pos.line + 1 });
          const contract = resolveBinding(ref, set, file, pos.line + 1, diagnostics);
          if (contract) checkSite({ file, line: pos.line + 1, column: pos.character + 1, node, contract, ref }, part, checker, set, diagnostics);
        }
      }
      ts.forEachChild(node, visit);
    };
    ts.forEachChild(sf, visit);

    // Type errors where the code uses the generated contract types are contract violations too.
    const usesGenerated = sf.statements.some((s) => ts.isImportDeclaration(s) && ts.isStringLiteral(s.moduleSpecifier) && /hivelink\.contracts(\.js|\.ts)?$/.test(s.moduleSpecifier.text));
    if (usesGenerated) {
      for (const d of program.getSemanticDiagnostics(sf)) {
        if (d.category !== ts.DiagnosticCategory.Error || d.start === undefined) continue;
        const p = sf.getLineAndCharacterOfPosition(d.start);
        diagnostics.push({
          severity: "error",
          code: "TS_ERROR",
          contract: "generated types",
          file,
          line: p.line + 1,
          column: p.character + 1,
          message: `TypeScript error in a file that uses the contract types: ${ts.flattenDiagnosticMessageText(d.messageText, " ")}`,
          remedy: `Build to the approved contract types in ${TYPES_FILE}. If the contract itself is wrong, propose an amendment.`,
        });
      }
    }
  }
  return { diagnostics, bindings, filesScanned };
}

/** Checks that a referenced version is the approved one; reports stale, unapproved and unknown refs. */
function resolveBinding(ref: string, set: ContractSet, file: string, line: number, out: Diagnostic[]): ApprovedContract | undefined {
  const r = parseRef(ref)!;
  const approved = set.contracts.find((c) => c.id === r.id);
  const hist = set.history[r.id];
  const status = hist?.find((h) => h.version === r.version)?.status;
  if (approved && approved.version === r.version) return approved;
  if (approved && r.version < approved.version) {
    const changes = approved.changes.map((c) => `${c.breaking ? "BREAKING " : ""}${c.path}: ${c.change}`).join("; ");
    out.push({
      severity: "error",
      code: "STALE_CONTRACT",
      contract: ref,
      file,
      line,
      expected: approved.ref,
      observed: ref,
      message: `This code is bound to ${ref}, which was superseded by ${approved.ref}${approved.breaking ? " (a breaking change)" : ""}.`,
      remedy: `Update the code to ${approved.ref}${changes ? ` (changes: ${changes})` : ""}, then change the comment to @hivelink ${approved.ref}.`,
      producers: approved.producers,
      consumers: approved.consumers,
    });
    return undefined;
  }
  if (!hist) {
    out.push({ severity: "error", code: "UNKNOWN_CONTRACT", contract: ref, file, line, message: `${r.id} does not exist in this room.`, remedy: "Check the id with get_approved_contracts, or propose the contract first." });
    return undefined;
  }
  out.push({
    severity: "error",
    code: "UNAPPROVED_CONTRACT",
    contract: ref,
    file,
    line,
    observed: status ?? "missing",
    expected: approved?.ref ?? "an approved version",
    message: `${ref} is ${status ? `not approved (${status})` : "not a version of this contract"}${approved ? `; the approved version is ${approved.ref}` : ""}.`,
    remedy: approved ? `Build to ${approved.ref}, or wait for the leader to approve ${ref}.` : `Wait for the leader to approve ${r.id} before building against it.`,
  });
  return undefined;
}

// ---- site checks -------------------------------------------------------------------

function checkSite(site: Site, part: Part | undefined, checker: ts.TypeChecker, set: ContractSet, out: Diagnostic[]) {
  const { node, contract } = site;
  const http = contract.kind === "http";
  const where = { contract: site.ref, file: site.file, line: site.line, column: site.column, producers: contract.producers, consumers: contract.consumers };

  // Route registration or fetch call (possibly wrapped in an expression statement or `await`).
  const call = callOf(node);
  if (call) {
    if (!http) return out.push({ ...where, severity: "unverified", code: "UNSUPPORTED_BINDING", message: `${site.ref} is a ${contract.kind} contract; a call can only be bound to an http contract.` });
    const { method: expMethod, path: expPath } = httpShape(contract.spec);
    const shape = routeOrFetch(call);
    if (!shape) return out.push({ ...where, severity: "unverified", code: "UNSUPPORTED_BINDING", message: "HiveLink cannot read this call. Supported: x.get(\"/path\", handler) style routes and fetch(url, { method }).", remedy: "Bind the response type or handler function instead." });
    if (shape.method !== expMethod) out.push({ ...where, severity: "error", code: "METHOD_MISMATCH", expected: expMethod, observed: shape.method, message: `HTTP method is ${shape.method}; ${site.ref} requires ${expMethod}.`, remedy: `Use ${expMethod} ${expPath}.` });
    if (shape.path === undefined) out.push({ ...where, severity: "unverified", code: "UNVERIFIABLE", message: "The URL is not a string literal or template, so the path cannot be checked." });
    else if (!pathMatches(shape.path, expPath, shape.kind)) out.push({ ...where, severity: "error", code: "PATH_MISMATCH", expected: expPath, observed: shape.path, message: `Path ${shape.path} does not match ${expPath} in ${site.ref}.`, remedy: `Use the path ${expPath}.` });
    if (shape.kind === "route" && shape.handler) {
      checkReturn(shape.handler, site, "response", checker, set, out);
    }
    return;
  }

  // Function or const holding a function: the return type is the response.
  const fn = functionOf(node);
  if (fn) return checkReturn(fn, site, part ?? "response", checker, set, out);

  // Declarations: interface, type alias, class, enum, or a typed variable.
  const t = declaredType(node, checker);
  if (!t) {
    return out.push({ ...where, severity: "unverified", code: "UNSUPPORTED_BINDING", message: `HiveLink cannot check a ${ts.SyntaxKind[node.kind]} here.`, remedy: "Put the comment directly above an interface, type alias, class, enum, function, typed const, route call or fetch call." });
  }
  const p: Part = http ? (part ?? "response") : "whole";
  const schema = schemaFor(contract, p, set);
  if (schema === undefined) return out.push({ ...where, severity: "error", code: "UNKNOWN_PART", message: `${site.ref} defines no ${p} schema.`, remedy: "Bind the part the contract defines (response, request or errors)." });
  compareType(t, schema, "$", site, checker, out, 0);
}

function callOf(node: ts.Node): ts.CallExpression | undefined {
  let n: ts.Node = node;
  if (ts.isExpressionStatement(n)) n = n.expression;
  if (ts.isVariableStatement(n)) {
    const init = n.declarationList.declarations[0]?.initializer;
    if (init) n = init;
  }
  if (ts.isAwaitExpression(n)) n = n.expression;
  return ts.isCallExpression(n) ? n : undefined;
}

function literalText(e: ts.Expression | undefined): string | undefined {
  if (!e) return undefined;
  if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return e.text;
  if (ts.isTemplateExpression(e)) return e.head.text + e.templateSpans.map((s) => `{}${s.literal.text}`).join("");
  return undefined;
}

function routeOrFetch(call: ts.CallExpression): { kind: "route" | "fetch"; method: string; path?: string; handler?: ts.SignatureDeclaration } | undefined {
  const callee = call.expression;
  const name = ts.isPropertyAccessExpression(callee) ? callee.name.text : ts.isIdentifier(callee) ? callee.text : "";
  if (name === "fetch") {
    let method = "GET";
    const opts = call.arguments[1];
    if (opts && ts.isObjectLiteralExpression(opts)) {
      for (const p of opts.properties) {
        if (ts.isPropertyAssignment(p) && ts.isIdentifier(p.name) && p.name.text === "method") method = (literalText(p.initializer) ?? "?").toUpperCase();
      }
    }
    const path = literalText(call.arguments[0]);
    return { kind: "fetch", method, ...(path !== undefined ? { path } : {}) };
  }
  if (ts.isPropertyAccessExpression(callee) && METHODS.has(name)) {
    const path = literalText(call.arguments[0]);
    const last = call.arguments[call.arguments.length - 1];
    const handler = last && (ts.isArrowFunction(last) || ts.isFunctionExpression(last)) ? last : undefined;
    return { kind: "route", method: name.toUpperCase(), ...(path !== undefined ? { path } : {}), ...(handler ? { handler } : {}) };
  }
  return undefined;
}

function pathMatches(observed: string, expected: string, kind: "route" | "fetch"): boolean {
  const e = normalizePath(expected);
  let o = normalizePath(observed.replace(/^https?:\/\/[^/]+/, ""));
  // A fetch URL may start with a base URL from a variable: `${API}/users/${id}`.
  if (kind === "fetch" && o[0] === "{}" && o.length === e.length + 1) o = o.slice(1);
  return o.length === e.length && o.every((s, i) => s === e[i]);
}

function functionOf(node: ts.Node): ts.SignatureDeclaration | undefined {
  if (ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node) || ts.isArrowFunction(node) || ts.isFunctionExpression(node)) return node;
  if (ts.isVariableStatement(node)) {
    const init = node.declarationList.declarations[0]?.initializer;
    if (init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init))) return init;
  }
  if (ts.isExportAssignment(node) && (ts.isArrowFunction(node.expression) || ts.isFunctionExpression(node.expression))) return node.expression;
  return undefined;
}

function declaredType(node: ts.Node, checker: ts.TypeChecker): ts.Type | undefined {
  if (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node) || ts.isClassDeclaration(node) || ts.isEnumDeclaration(node)) {
    const sym = node.name ? checker.getSymbolAtLocation(node.name) : undefined;
    return sym ? checker.getDeclaredTypeOfSymbol(sym) : undefined;
  }
  if (ts.isVariableStatement(node)) {
    const d = node.declarationList.declarations[0];
    if (d?.type) return checker.getTypeFromTypeNode(d.type);
    if (d) return checker.getTypeAtLocation(d.name);
  }
  if (ts.isPropertySignature(node) || ts.isPropertyDeclaration(node)) return checker.getTypeAtLocation(node);
  return undefined;
}

function checkReturn(fn: ts.SignatureDeclaration, site: Site, part: Part, checker: ts.TypeChecker, set: ContractSet, out: Diagnostic[]) {
  const where = { contract: site.ref, file: site.file, line: site.line, column: site.column };
  const sig = checker.getSignatureFromDeclaration(fn);
  if (!sig) return;
  const raw = checker.getReturnTypeOfSignature(sig);
  const t = checker.getAwaitedType(raw) ?? raw;
  if (t.flags & (ts.TypeFlags.Void | ts.TypeFlags.Undefined)) {
    return out.push({ ...where, severity: "unverified", code: "UNVERIFIABLE", message: "The handler returns nothing, so its response cannot be checked (reply.send(...) is not analyzed).", remedy: "Return the response object from the handler, or bind the response type instead." });
  }
  const schema = schemaFor(site.contract, site.contract.kind === "http" ? part : "whole", set);
  if (schema === undefined) return;
  compareType(t, schema, "$", { ...site, mode: fn.type ? "declaration" : "value" }, checker, out, 0);
}

// ---- type vs schema --------------------------------------------------------------

const F = ts.TypeFlags;
const isNullish = (t: ts.Type) => Boolean(t.flags & (F.Null | F.Undefined | F.Void));
const describe = (s: Json): string => {
  if (Array.isArray(s["enum"])) return (s["enum"] as unknown[]).map((v) => JSON.stringify(v)).join(" | ");
  if ("const" in s) return JSON.stringify(s["const"]);
  const t = s["type"];
  if (Array.isArray(t)) return t.join(" | ");
  if (typeof t === "string") return t === "integer" ? "integer" : t;
  if (isObj(s["properties"])) return "object";
  return "any";
};

function literalValue(t: ts.Type): string | undefined {
  if (t.isStringLiteral()) return JSON.stringify(t.value);
  if (t.isNumberLiteral()) return JSON.stringify(t.value);
  if (t.flags & F.BooleanLiteral) return (t as unknown as { intrinsicName: string }).intrinsicName;
  return undefined;
}

function kindOf(t: ts.Type, checker: ts.TypeChecker): string {
  if (t.flags & (F.Any | F.Unknown)) return "any";
  if (t.flags & F.StringLike) return "string";
  if (t.flags & F.NumberLike) return "number";
  if (t.flags & F.BooleanLike) return "boolean";
  if (t.flags & F.Null) return "null";
  if (checker.isArrayType(t) || checker.isTupleType(t)) return "array";
  if (t.flags & F.Object || t.flags & F.Intersection) return "object";
  return "other";
}

const accepts = (schemaType: string, k: string) => schemaType === k || (schemaType === "integer" && k === "number");

function compareType(t: ts.Type, rawSchema: unknown, path: string, site: Site, checker: ts.TypeChecker, out: Diagnostic[], depth: number) {
  const where = { contract: site.ref, file: site.file, line: site.line, column: site.column, path, producers: site.contract.producers, consumers: site.contract.consumers };
  if (depth > 12 || !isObj(rawSchema)) return;
  const schema = rawSchema;
  const observed = checker.typeToString(t);

  if (t.flags & (F.Any | F.Unknown)) {
    return out.push({ ...where, severity: "unverified", code: "UNVERIFIABLE", expected: describe(schema), observed, message: `${path} is typed ${observed}, so it cannot be checked.`, remedy: `Give it the contract type (${describe(schema)}).` });
  }

  // Unions: split off null/undefined, then handle literal sets (enums) or compare each member.
  const members = t.isUnion() ? t.types : [t];
  const schemaTypes = Array.isArray(schema["type"]) ? (schema["type"] as unknown[]).map(String) : typeof schema["type"] === "string" ? [schema["type"]] : [];
  const allowsNull = schemaTypes.includes("null") || (Array.isArray(schema["enum"]) && (schema["enum"] as unknown[]).includes(null));
  const nullish = members.filter(isNullish);
  const rest = members.filter((m) => !isNullish(m));
  if (nullish.some((m) => m.flags & F.Null) && !allowsNull) {
    out.push({ ...where, severity: "error", code: "TYPE_MISMATCH", expected: describe(schema), observed, message: `${path} can be null in code, but ${site.ref} does not allow null.`, remedy: "Remove null from the type, or amend the contract." });
  }

  const enumValues = Array.isArray(schema["enum"]) ? (schema["enum"] as unknown[]).filter((v) => v !== null).map((v) => JSON.stringify(v)) : "const" in schema ? [JSON.stringify(schema["const"])] : undefined;
  if (enumValues) {
    const values = rest.map(literalValue);
    if (rest.length === 2 && rest.every((m) => m.flags & F.BooleanLiteral) && !enumValues.includes("true")) values.splice(0, 2, "boolean");
    if (values.some((v) => v === undefined)) {
      return out.push({ ...where, severity: "error", code: "ENUM_MISMATCH", expected: enumValues.join(" | "), observed, message: `${path} must be exactly one of ${enumValues.join(" | ")}, but the code allows any ${kindOf(rest.find((m) => literalValue(m) === undefined) ?? t, checker)}.`, remedy: `Type it as ${enumValues.join(" | ")} (import it from ${TYPES_FILE}).` });
    }
    const extra = values.filter((v) => !enumValues.includes(v!));
    const missing = site.mode === "value" ? [] : enumValues.filter((v) => !values.includes(v));
    if (extra.length || missing.length) {
      out.push({
        ...where,
        severity: "error",
        code: "ENUM_MISMATCH",
        expected: enumValues.join(" | "),
        observed: values.join(" | "),
        message: `${path}: ${[extra.length ? `code allows ${extra.join(", ")}, which ${site.ref} does not define` : "", missing.length ? `code lacks ${missing.join(", ")}` : ""].filter(Boolean).join("; ")}.`,
        remedy: `Use exactly ${enumValues.join(" | ")}, or propose an amendment to ${site.contract.id}.`,
      });
    }
    return;
  }

  if (Array.isArray(schema["oneOf"]) || Array.isArray(schema["anyOf"]) || Array.isArray(schema["allOf"])) {
    return out.push({ ...where, severity: "note", code: "UNVERIFIABLE", message: `${path} uses oneOf/anyOf/allOf, which HiveLink does not compare with TypeScript types yet.` });
  }

  if (rest.length > 1 && !rest.every((m) => m.flags & F.BooleanLiteral)) {
    const kinds = [...new Set(rest.map((m) => kindOf(m, checker)))];
    const bad = kinds.filter((k) => !schemaTypes.some((s) => accepts(s, k)) && !(schemaTypes.length === 0 && k === "object" && isObj(schema["properties"])));
    if (bad.length) return out.push({ ...where, severity: "error", code: "TYPE_MISMATCH", expected: describe(schema), observed, message: `${path} is ${observed} in code; ${site.ref} expects ${describe(schema)}.`, remedy: `Make it ${describe(schema)}.` });
    if (kinds.length === 1 && kinds[0] === "object") return out.push({ ...where, severity: "note", code: "UNVERIFIABLE", message: `${path} is a union of object types; members are not compared one by one.` });
    return;
  }

  const one = rest[0] ?? t;
  const k = kindOf(one, checker);
  const expected = schemaTypes.length ? schemaTypes : isObj(schema["properties"]) ? ["object"] : [];
  if (expected.length && !expected.some((s) => accepts(s, k))) {
    return out.push({ ...where, severity: "error", code: "TYPE_MISMATCH", expected: describe(schema), observed, message: `${path} is ${observed} (${k}) in code; ${site.ref} expects ${describe(schema)}.`, remedy: `Change ${path} to ${describe(schema)}, or propose an amendment to ${site.contract.id}.` });
  }

  if (k === "array") {
    const el = checker.isArrayType(one) ? checker.getTypeArguments(one as ts.TypeReference)[0] : undefined;
    if (el && schema["items"] !== undefined) compareType(el, schema["items"], `${path}[]`, site, checker, out, depth + 1);
    return;
  }
  if (k !== "object" || !isObj(schema["properties"])) return;

  const props = schema["properties"];
  const required = new Set(Array.isArray(schema["required"]) ? (schema["required"] as unknown[]).map(String) : []);
  const tsProps = checker.getPropertiesOfType(one);
  const tsNames = new Set(tsProps.map((p) => p.name));
  const extras = tsProps.map((p) => p.name).filter((n) => !(n in props));
  for (const [name, sub] of Object.entries(props)) {
    const p = checker.getPropertyOfType(one, name);
    const ppath = `${path}.${name}`;
    if (!p) {
      if (required.has(name)) {
        const hint = closest(name, extras);
        out.push({
          ...where,
          path: ppath,
          severity: "error",
          code: "MISSING_PROPERTY",
          expected: `${name}: ${describe(isObj(sub) ? sub : {})}`,
          observed: hint ? `${hint} (not in the contract)` : "missing",
          message: `${ppath} is required by ${site.ref} but missing in code${hint ? `; the code has ${hint}, which the contract does not define` : ""}.`,
          remedy: hint ? `Rename ${hint} to ${name} (or propose an amendment that renames it).` : `Add ${name}.`,
        });
      }
      continue;
    }
    const optional = Boolean(p.flags & ts.SymbolFlags.Optional);
    if (optional && required.has(name)) {
      out.push({ ...where, path: ppath, severity: "error", code: "OPTIONALITY", expected: "required", observed: "optional", message: `${ppath} is optional in code but required by ${site.ref}.`, remedy: `Make ${name} required.` });
    } else if (!optional && !required.has(name) && site.mode !== "value") {
      out.push({ ...where, path: ppath, severity: "warning", code: "OPTIONALITY", expected: "optional", observed: "required", message: `${ppath} is required in code but optional in ${site.ref}; values from other components may not have it.`, remedy: `Make ${name} optional, or amend the contract to require it.` });
    }
    const decl = p.valueDeclaration ?? p.declarations?.[0] ?? site.node;
    let pt = checker.getTypeOfSymbolAtLocation(p, decl);
    if (optional) pt = checker.getNonNullableType(pt);
    compareType(pt, sub, ppath, site, checker, out, depth + 1);
  }
  const strictExtras = schema["additionalProperties"] === false;
  for (const name of extras) {
    if (!tsNames.has(name)) continue;
    out.push({
      ...where,
      path: `${path}.${name}`,
      severity: strictExtras ? "error" : "warning",
      code: "EXTRA_PROPERTY",
      expected: "not present",
      observed: name,
      message: `${path}.${name} is not in ${site.ref}${strictExtras ? ", which allows no other properties" : "; other components do not know about it"}.`,
      remedy: `Remove ${name}, or propose an amendment that adds it.`,
    });
  }
}

/** Likely rename: same letters ignoring case and separators, or a small edit distance. */
function closest(name: string, candidates: string[]): string | undefined {
  const norm = (s: string) => s.toLowerCase().replace(/[_-]/g, "");
  const exact = candidates.find((c) => norm(c) === norm(name));
  if (exact) return exact;
  let best: { c: string; d: number } | undefined;
  for (const c of candidates) {
    const d = lev(norm(c), norm(name));
    if (d <= Math.max(2, Math.floor(name.length / 2)) && (!best || d < best.d)) best = { c, d };
  }
  return best?.c ?? (candidates.length === 1 ? candidates[0] : undefined);
}

function lev(a: string, b: string): number {
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) dp[0]![j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) dp[i]![j] = Math.min(dp[i - 1]![j]! + 1, dp[i]![j - 1]! + 1, dp[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
  return dp[a.length]![b.length]!;
}
