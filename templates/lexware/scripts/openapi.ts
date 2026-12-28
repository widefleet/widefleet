// Lexware publishes its API reference only as one HTML page, without a
// machine-readable description. `describe` reads that page into an OpenAPI 3.0
// description: every request line `GET {resourceurl}/v1/…` becomes an
// operation with the section's text as its description, the properties tables
// become schemas, nested through their links or the labels above their tables,
// and the parameter tables become query parameters. The results below say what
// each operation answers with, which the page shows only as samples. A request
// line the results do not list, or a listed operation the page no longer
// shows, stops the generator, so the template follows every change of the API.
//
// The samples complete the tables: a request's field the tables leave out,
// such as a dunning's `totalPrice`, and an answer's null. Each create and
// update takes its own body, which requires the fields the page's required
// properties tables and every request sample name.

import { z } from "zod";

/** Lexware's API reference, which the description is read from. */
export const docsPage = "https://developers.lexware.io/docs/";

const server = "https://api.lexware.io";

/** A schema as the description writes it. */
interface Schema {
  type?: "object" | "array" | "string" | "number" | "integer" | "boolean";
  format?: "uuid" | "date-time" | "binary";
  description?: string;
  readOnly?: true;
  properties?: { [name: string]: Schema };
  required?: string[];
  items?: Schema;
  additionalProperties?: true;
  enum?: string[];
  nullable?: true;
  $ref?: string;
}

interface Parameter {
  name: string;
  in: "query" | "path" | "header";
  required: boolean;
  description?: string;
  schema: Schema;
}

interface Content {
  "application/json"?: { schema: Schema };
  "multipart/form-data"?: { schema: Schema };
  "*/*"?: { schema: Schema };
}

interface OperationObject {
  summary: string;
  description: string;
  parameters: Parameter[];
  requestBody?: { required: true; content: Content };
  responses: {
    "200"?: { description: string; content: Content };
    "204"?: { description: string };
  };
}

// What an operation answers with: one of the schemas below, a page or list of
// them, or the fixed answers the page shows as samples.
type Result =
  | { schema: string }
  | { page: string }
  | { list: string }
  | { content: string }
  | { answer: "action" | "document" | "upload" | "file" | "none" };

/** What an operation sends and answers with. */
export interface Operation {
  body?: string;
  result: Result;
}

/** The schema each properties section describes, by the section's ID. */
export const resources = {
  "articles-endpoint-article-properties": "Article",
  "contacts-endpoint-contact-properties": "Contact",
  "countries-endpoint-country-properties": "Country",
  "credit-notes-endpoint-credit-notes-properties": "CreditNote",
  "delivery-notes-endpoint-delivery-notes-properties": "DeliveryNote",
  "dunnings-endpoint-dunnings-properties": "Dunning",
  "down-payment-invoices-endpoint-down-payment-invoices-properties": "DownPaymentInvoice",
  "event-subscriptions-endpoint-event-subscriptions-properties": "EventSubscription",
  "invoices-endpoint-invoices-properties": "Invoice",
  "order-confirmations-endpoint-order-confirmations-properties": "OrderConfirmation",
  "payments-endpoint-payments-properties": "Payment",
  "payment-conditions-endpoint-payment-conditions-properties": "PaymentCondition",
  "posting-categories-endpoint-posting-categories-properties": "PostingCategory",
  "print-layouts-endpoint-print-layout-properties": "PrintLayout",
  "profile-endpoint-profile-properties": "Profile",
  "quotations-endpoint-quotations-properties": "Quotation",
  "recurring-templates-endpoint-recurring-template-properties": "RecurringTemplate",
  "voucherlist-endpoint-voucherlist-properties": "VoucherlistItem",
  "vouchers-endpoint-voucher-properties": "Voucher",
} as const;

type Resource = (typeof resources)[keyof typeof resources];

const action = { answer: "action" } as const;

const file = { answer: "file" } as const;

const none = { answer: "none" } as const;

const upload = { answer: "upload" } as const;

// Sales vouchers share their operations: create, also from a preceding
// voucher, read, render the deprecated document and download the file.
const salesVoucher = (path: string, schema: Resource) => ({
  [`POST ${path}`]: { body: schema, result: action },
  [`GET ${path}/{id}`]: { result: { schema } },
  [`GET ${path}/{id}/document`]: { result: { answer: "document" } },
  [`GET ${path}/{id}/file`]: { result: file },
});

/** Each operation of the page, by method and path, with its body and result. */
export const results = {
  "POST /v1/articles": { body: "Article", result: action },
  "GET /v1/articles/{id}": { result: { schema: "Article" } },
  "PUT /v1/articles/{id}": { body: "Article", result: action },
  "DELETE /v1/articles/{id}": { result: none },
  "GET /v1/articles": { result: { page: "Article" } },
  "POST /v1/contacts": { body: "Contact", result: action },
  "GET /v1/contacts/{id}": { result: { schema: "Contact" } },
  "PUT /v1/contacts/{id}": { body: "Contact", result: action },
  "GET /v1/contacts": { result: { page: "Contact" } },
  "GET /v1/countries": { result: { list: "Country" } },
  ...salesVoucher("/v1/credit-notes", "CreditNote"),
  ...salesVoucher("/v1/delivery-notes", "DeliveryNote"),
  ...salesVoucher("/v1/dunnings", "Dunning"),
  "GET /v1/down-payment-invoices/{id}": { result: { schema: "DownPaymentInvoice" } },
  "GET /v1/down-payment-invoices/{id}/file": { result: file },
  "POST /v1/event-subscriptions": { body: "EventSubscription", result: action },
  "GET /v1/event-subscriptions/{subscriptionId}": { result: { schema: "EventSubscription" } },
  "GET /v1/event-subscriptions": { result: { content: "EventSubscription" } },
  "DELETE /v1/event-subscriptions/{subscriptionId}": { result: none },
  "POST /v1/files": { body: "upload", result: upload },
  "GET /v1/files/{id}": { result: file },
  ...salesVoucher("/v1/invoices", "Invoice"),
  ...salesVoucher("/v1/order-confirmations", "OrderConfirmation"),
  "GET /v1/payments/{voucherId}": { result: { schema: "Payment" } },
  "GET /v1/payment-conditions": { result: { list: "PaymentCondition" } },
  "GET /v1/posting-categories": { result: { list: "PostingCategory" } },
  "GET /v1/print-layouts": { result: { list: "PrintLayout" } },
  "GET /v1/profile": { result: { schema: "Profile" } },
  ...salesVoucher("/v1/quotations", "Quotation"),
  "GET /v1/recurring-templates/{id}": { result: { schema: "RecurringTemplate" } },
  "GET /v1/recurring-templates": { result: { page: "RecurringTemplate" } },
  "GET /v1/voucherlist": { result: { page: "VoucherlistItem" } },
  "POST /v1/vouchers": { body: "Voucher", result: action },
  "GET /v1/vouchers/{id}": { result: { schema: "Voucher" } },
  "PUT /v1/vouchers/{id}": { body: "Voucher", result: action },
  "GET /v1/vouchers": { result: { page: "Voucher" } },
  "POST /v1/vouchers/{id}/files": { body: "upload", result: upload },
} satisfies Record<string, Operation & { body?: Resource | "upload" }>;

/** The resources and results a description is read with. */
export interface Rules {
  resources: Readonly<Record<string, string>>;
  results: Readonly<Record<string, Operation>>;
}

// The answers the page shows only as samples.
const fixedSchemas = {
  ActionResult: {
    type: "object",
    description:
      "What Lexware answers a change with: the resource's ID, its address and its new version.",
    properties: {
      id: { type: "string", format: "uuid" },
      resourceUri: { type: "string" },
      createdDate: { type: "string", format: "date-time" },
      updatedDate: { type: "string", format: "date-time" },
      version: { type: "integer" },
    },
  },
  DocumentFile: {
    type: "object",
    properties: {
      documentFileId: {
        type: "string",
        format: "uuid",
        description: "The ID that `downloadFile` downloads the document's PDF with.",
      },
    },
  },
  FileUpload: {
    type: "object",
    properties: {
      id: { type: "string", format: "uuid", description: "The uploaded file's ID." },
      voucherId: {
        type: "string",
        format: "uuid",
        description: "The ID of the bookkeeping voucher the file belongs to.",
      },
    },
  },
} satisfies Record<string, Schema>;

// --- Reading the page ---

const entities = new Map([
  ["amp", "&"],
  ["lt", "<"],
  ["gt", ">"],
  ["quot", '"'],
  ["apos", "'"],
  ["nbsp", " "],
]);

const decode = (value: string) =>
  value.replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (entity, name: string) =>
    /^#x/i.test(name)
      ? String.fromCodePoint(Number.parseInt(name.slice(2), 16))
      : name.startsWith("#")
        ? String.fromCodePoint(Number.parseInt(name.slice(1), 10))
        : (entities.get(name) ?? entity),
  );

/** The text of an HTML fragment, with code in backticks and line breaks kept. */
const text = (html: string) =>
  decode(
    html
      .replace(/<br\s*\/?>/g, "\n")
      .replace(/<li>/g, "\n- ")
      .replace(/<code>([\s\S]*?)<\/code>/g, (_, code: string) => `\`${code}\``)
      .replace(/<[^>]+>/g, ""),
  )
    .split("\n")
    .flatMap((line) => {
      const trimmed = line.replace(/\s+/g, " ").trim();

      return trimmed ? [trimmed] : [];
    })
    .join("\n");

interface Table {
  headers: string[];
  rows: string[][];
}

type Block =
  | { kind: "heading"; level: number; id: string; title: string }
  | { kind: "anchor"; id: string }
  | { kind: "table"; table: Table; anchor: string | null; label: string | null }
  | { kind: "sample"; request: boolean; value: Json }
  | { kind: "text"; html: string };

const json = z.json();

type Json = z.infer<typeof json>;

const jsonObject = z.record(z.string(), json);

// A sample: a request's body, which curl sends with `-d`, or an answer. A
// sample that is no JSON, such as a download, shows no fields.
const sample = (html: string): Block | null => {
  const code = decode(html.replace(/<[^>]+>/g, "")).trim();
  const body = /\s-d\s+'([\s\S]*)'$/.exec(code)?.[1];
  const source = body ?? (/^[[{]/.test(code) ? code : null);

  if (source === null) return null;

  try {
    return { kind: "sample", request: body !== undefined, value: json.parse(JSON.parse(source)) };
  } catch {
    return null;
  }
};

const cells = (row: string, tag: "td" | "th") =>
  [...row.matchAll(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, "g"))].map(
    (cell) => cell[1] ?? "",
  );

const table = (html: string): Table => {
  const [head = "", body = ""] = html.split("</thead>");

  return {
    headers: cells(head, "th").map((cell) => text(cell)),
    rows: [...body.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/g)].map((row) =>
      cells(row[1] ?? "", "td"),
    ),
  };
};

// Tags may carry attributes, such as a class the page's styles add.
const blockPattern =
  /<h([1-3])\s+id=['"]([^'"]+)['"][^>]*>([\s\S]*?)<\/h\1>|<div\s+id=['"]([^'"]+)['"][^>]*><\/div>|<table\b[^>]*>([\s\S]*?)<\/table>|<blockquote\b[^>]*>[\s\S]*?<\/blockquote>|<div\s+class=['"]highlight['"][^>]*>([\s\S]*?)<\/div>|<aside\b[^>]*>([\s\S]*?)<\/aside>|<ul\b[^>]*>([\s\S]*?)<\/ul>|<p\b[^>]*>([\s\S]*?)<\/p>/g;

/** The page's content in order: headings, anchors, tables with their anchor and label, and text. */
const blocks = (html: string) => {
  const start = html.search(/<h1\s+id=/);

  if (start < 0) throw new Error("Lexware's API reference no longer has its sections");

  const found: Block[] = [];
  let anchor: string | null = null;
  let label: string | null = null;

  for (const match of html.slice(start).matchAll(blockPattern)) {
    const [, level, id, title, div, tableHtml, code, aside, list, paragraph] = match;

    if (level && id && title !== undefined) {
      found.push({ kind: "heading", level: Number(level), id, title: text(title) });
      anchor = null;
      label = null;
    } else if (div) {
      found.push({ kind: "anchor", id: div });
      anchor = div;
    } else if (tableHtml !== undefined) {
      found.push({ kind: "table", table: table(tableHtml), anchor, label });
      anchor = null;
      label = null;
    } else if (code !== undefined) {
      const shown = sample(code);

      if (shown) found.push(shown);
    } else if (aside !== undefined || list !== undefined) {
      found.push({ kind: "text", html: aside ?? `<ul>${list}</ul>` });
    } else if (paragraph !== undefined) {
      // A bold paragraph names the table below it, such as "Price object details".
      const strong = /^\s*<strong>([\s\S]*?)<\/strong>\s*$/.exec(paragraph);

      if (strong) label = text(strong[1] ?? "");

      found.push({ kind: "text", html: paragraph });
    }
  }

  return found;
};

interface Section {
  id: string;
  title: string;
  blocks: Block[];
}

/** The page's sections of levels one and two, each with the blocks up to the next. */
const sections = (all: Block[]) => {
  const found: Section[] = [];

  for (const block of all) {
    if (block.kind === "heading" && block.level <= 2) {
      found.push({ id: block.id, title: block.title, blocks: [] });
      continue;
    }

    found.at(-1)?.blocks.push(block);
  }

  return found;
};

// --- Properties and parameters ---

interface Row {
  name: string;
  links: string[];
  type: string | null;
  list: boolean;
  description: string;
  readOnly: boolean;
}

// A row's first cell: the name, linked to its details or not, then its type,
// such as `name<br><code>string</code>` or `subItems<br />List of line item <code>object</code>s`.
const row = (cells: string[]): Row | null => {
  const [first = "", ...rest] = cells;
  const [nameHtml = "", typeHtml = ""] = first.split(/<br\s*\/?>/, 2);
  const description = rest.at(-1) ?? "";

  // The name links to its details, or the description does, such as "Each
  // entry is an object of address".
  const links = [nameHtml, description].flatMap((html) =>
    [...html.matchAll(/<a\b[^>]*\bhref="#([^"]+)"/g)].map((match) => match[1] ?? ""),
  );

  const name = text(nameHtml);

  const type =
    [...typeHtml.matchAll(/<code\b[^>]*>([^<]*)<\/code>/g)].at(-1)?.[1]?.toLowerCase() ?? null;

  if (!/^[A-Za-z][\w.]*$/.test(name)) return null;

  return {
    name,
    links,
    type,
    list: /list of/i.test(text(typeHtml)),
    description: text(description)
      .replace(/\n?Read-only\.$/, "")
      .trim(),
    readOnly: /<em>Read-only\.<\/em>\s*$/.test(description.trim()),
  };
};

// A properties table names each property's type, unlike tables of values
// such as the business features.
const isProperties = (table: Table) =>
  /property/i.test(table.headers[0] ?? "") &&
  /description/i.test(table.headers[1] ?? "") &&
  table.rows.some((cells) => row(cells)?.type);

const isParameters = (table: Table) => /^parameter/i.test((table.headers[0] ?? "").trim());

const words = (value: string) =>
  value
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean);

// The words of a label that name what it details: "Price object details" is "Price".
const labelWords = (label: string) =>
  words(label).filter((word) => !/^(details?|object|properties)$/i.test(word));

const pascal = (parts: string[]) =>
  parts.map((word) => `${word[0]?.toUpperCase() ?? ""}${word.slice(1)}`).join("");

// A label as the property it details: "Price object details" is `price`.
const labelKey = (label: string) => labelWords(label).join("").toLowerCase();

const scalar = (type: string | null, description: string): Schema => {
  switch (type) {
    case "uuid":
      return { type: "string", format: "uuid" };
    case "datetime":
      return { type: "string", format: "date-time" };
    case "number":
      return { type: "number" };
    case "integer":
      return { type: "integer" };
    case "boolean":
      return { type: "boolean" };
    // Lexware's enums are open: new values come without notice, and the
    // descriptions name the current ones.
    case "string":
    case "enum":
    case "date":
      return { type: "string" };
    // The content of a page, which each paged list describes.
    case "complex":
      return {};
    default:
      throw new Error(`Unknown type ${type} in "${description}"`);
  }
};

const ref = (name: string): Schema => ({ $ref: `#/components/schemas/${name}` });

/**
 * The schemas of one properties section: the first table is the resource,
 * and the tables below detail its objects and lists, found by the link of a
 * property or by their label.
 */
const resourceSchemas = (
  name: string,
  section: Block[],
  anchors: Map<string, Table>,
  schemas: Map<string, Schema>,
) => {
  const tables = section.flatMap((block) =>
    block.kind === "table" && isProperties(block.table) ? [block] : [],
  );

  const [root, ...details] = tables;

  if (!root) throw new Error(`The ${name} section has no properties table`);

  const named = new Map<Table, string>();

  const detailsOf = (property: Row) => {
    const linked = property.links.flatMap((link) => anchors.get(link) ?? [])[0];

    if (linked)
      return { table: linked, label: details.find((detail) => detail.table === linked)?.label };

    // Without a link, or one that goes nowhere: the table labeled with the
    // property's name, or for "List of line item objects" the line items.
    const keys = [property.name.toLowerCase()];

    if (property.list && property.type === "object") keys.push("lineitems");

    const found = details.find(
      (detail) => detail.label !== null && keys.includes(labelKey(detail.label)),
    );

    return found ? { table: found.table, label: found.label } : null;
  };

  const schemaOf = (table: Table, schemaName: string): string => {
    const existing = named.get(table);

    if (existing) return existing;

    if (schemas.has(schemaName)) throw new Error(`Two tables of ${name} are named ${schemaName}`);

    named.set(table, schemaName);
    const properties: Record<string, Schema> = {};

    for (const cells of table.rows) {
      const property = row(cells);

      // A row the page writes differently than all others would drop its
      // property silently, so it stops the generator.
      if (!property || (property.type === null && !property.list))
        throw new Error(`A property of ${schemaName} no longer reads as one: ${cells.join(" | ")}`);

      const many = property.type === "list" || property.list;
      const found = many || property.type === "object" ? detailsOf(property) : null;

      const nested = (details: NonNullable<typeof found>) => {
        const plural = pascal(details.label ? labelWords(details.label) : [property.name]);

        // A list's details describe one item: `lineItems` are `LineItem`s.
        const base = many && /[^s]s$/.test(plural) ? plural.slice(0, -1) : plural;

        // A table that holds itself, such as line items with sub-items, refers to itself.
        return ref(schemaOf(details.table, base.startsWith(name) ? base : `${name}${base}`));
      };

      // A list without details holds text where it says so, such as email
      // addresses or file IDs, and any JSON otherwise.
      const items = (): Schema =>
        found
          ? nested(found)
          : /type string|uuid/i.test(property.description)
            ? { type: "string" }
            : {};

      const value: Schema = many
        ? { type: "array", items: items() }
        : property.type === "object"
          ? found
            ? nested(found)
            : { type: "object", additionalProperties: true }
          : scalar(property.type, property.description);

      if (property.description) value.description = property.description;

      if (property.readOnly) value.readOnly = true;

      properties[property.name] = value;
    }

    schemas.set(schemaName, { type: "object", properties });

    return schemaName;
  };

  schemaOf(root.table, name);
};

/** The query parameters a section's parameter tables describe. */
const tableParameters = (section: Block[], paging: Map<string, Parameter>) =>
  section.flatMap((block) => {
    if (block.kind !== "table" || !isParameters(block.table)) return [];

    const requiredColumn = block.table.headers.findIndex((header) => /^required$/i.test(header));

    return block.table.rows.flatMap((cells): Parameter[] => {
      const parameter = row(cells);

      if (!parameter) return [];

      return [
        {
          name: parameter.name,
          in: "query",
          required: requiredColumn >= 0 && /^yes$/i.test(text(cells[requiredColumn] ?? "")),
          description: parameter.description,
          schema: parameter.type
            ? scalar(parameter.type, parameter.description)
            : (paging.get(parameter.name)?.schema ?? { type: "string" }),
        },
      ];
    });
  });

// --- Operations ---

interface Line {
  method: string;
  path: string;
  query: string;
}

// `POST {resourceurl}/v1/invoices?precedingSalesVoucherId={id}[&finalize=true]`
const requestLine = (html: string): Line | null => {
  const match = /^\s*<code>(GET|POST|PUT|DELETE|PATCH) \{resourceurl\}([^<]*)<\/code>\.?\s*$/.exec(
    html,
  );

  if (!match?.[1] || match[2] === undefined) return null;

  const target = decode(match[2]);
  const end = target.search(/[?[]/);

  return {
    method: match[1],
    path: end < 0 ? target : target.slice(0, end),
    query: end < 0 ? "" : target.slice(end),
  };
};

// The query parameters a request line names: `name=value` pairs, required
// unless in brackets, and placeholders such as `{voucherType}`. Filters and
// paging, such as `filter_1` and `{paging}`, come from the section's tables.
const lineParameters = (query: string) => {
  const names = new Map<string, boolean>();
  let depth = 0;
  let index = 0;

  while (index < query.length) {
    const character = query[index];

    if (character === "[") depth++;

    if (character === "]") depth--;

    const rest = query.slice(index);
    const pair = /^[?&]?([A-Za-z]\w*)=/.exec(rest);
    const placeholder = /^\{&?([A-Za-z]\w*)\}/.exec(rest);
    const match = pair ?? placeholder;
    const found = match?.[1];

    if (!match || !found) {
      index++;
      continue;
    }

    if (!/^(filter_\w+|paging|sorting)$/.test(found))
      names.set(found, (names.get(found) ?? true) && depth === 0);

    index += match[0].length;

    // A pair's value, such as `{id}` in `precedingSalesVoucherId={id}`, is no name.
    if (pair) index += /^\{[^}]*\}|^[^&[\]]*/.exec(query.slice(index))?.[0].length ?? 0;
  }

  return names;
};

// The text of a section, with tables without types, such as the required
// properties or the media types a download offers, as lines of cells.
const prose = (section: Block[]) =>
  section
    .flatMap((block) => {
      if (block.kind === "text") return requestLine(block.html) ? [] : [text(block.html)];

      if (block.kind !== "table" || isParameters(block.table) || isProperties(block.table))
        return [];

      return [
        [block.table.headers, ...block.table.rows.map((cells) => cells.map((cell) => text(cell)))]
          .map((cells) => cells.map((cell) => cell.replaceAll("\n", " ")).join(" | "))
          .join("\n"),
      ];
    })
    .filter(Boolean)
    .join("\n\n");

const jsonAnswer = (schema: Schema): OperationObject["responses"] => ({
  "200": { description: "OK", content: { "application/json": { schema } } },
});

const fixedAnswers = {
  action: jsonAnswer(ref("ActionResult")),
  document: jsonAnswer(ref("DocumentFile")),
  upload: jsonAnswer(ref("FileUpload")),
  file: {
    "200": {
      description: "The file",
      content: { "*/*": { schema: { type: "string", format: "binary" } } },
    },
  },
  none: { "204": { description: "No content" } },
} satisfies Record<string, OperationObject["responses"]>;

// The schema of an answer that lists a resource, which its samples complete.
const resultSchema = (result: Result): Schema | null => {
  if ("answer" in result) return null;

  if ("schema" in result) return ref(result.schema);

  if ("list" in result) return { type: "array", items: ref(result.list) };

  if ("content" in result)
    return {
      type: "object",
      properties: { content: { type: "array", items: ref(result.content) } },
    };

  return ref(`${result.page}Page`);
};

const responseOf = (result: Result) => {
  if ("answer" in result) return fixedAnswers[result.answer];

  if ("schema" in result) return jsonAnswer(ref(result.schema));

  if ("list" in result) return jsonAnswer({ type: "array", items: ref(result.list) });

  if ("content" in result)
    return jsonAnswer({
      type: "object",
      properties: { content: { type: "array", items: ref(result.content) } },
    });

  return jsonAnswer(ref(`${result.page}Page`));
};

// The body an upload sends: the file, and for the files endpoint its upload type.
const uploadBody = (path: string) => {
  const file: Schema = {
    type: "string",
    format: "binary",
    description: "The file: a PDF, image or XML e-invoice of up to 5 MB.",
  };

  const type: Schema = {
    type: "string",
    description: "The upload type. `voucher` uploads a voucher for bookkeeping.",
  };

  const properties = path === "/v1/files" ? { file, type } : { file };

  return {
    required: true,
    content: {
      "multipart/form-data": {
        schema: { type: "object", required: Object.keys(properties), properties },
      },
    },
  } as const;
};

// --- Samples and required properties ---

const schemaPrefix = "#/components/schemas/";

/** The schema a value refers to, or the value itself. */
const resolved = (schemas: Map<string, Schema>, value: Schema) =>
  value.$ref ? schemas.get(value.$ref.slice(schemaPrefix.length)) : value;

/** The schema of a sample's value, for a field the tables leave out. */
const inferred = (value: Json): Schema => {
  if (value === null) return {};

  if (Array.isArray(value)) {
    const [first] = value;

    return { type: "array", items: first === undefined ? {} : inferred(first) };
  }

  const object = jsonObject.safeParse(value);

  if (object.success)
    return {
      type: "object",
      properties: Object.fromEntries(
        Object.entries(object.data).map(([name, field]) => [name, inferred(field)] as const),
      ),
    };

  if (z.string().safeParse(value).success) return { type: "string" };

  if (z.number().safeParse(value).success) return { type: "number" };

  return { type: "boolean" };
};

/**
 * Completes a schema with a sample: a request's fields that the tables leave
 * out, and the nulls an answer shows, such as a paused template's
 * `nextExecutionDate`.
 */
const complete = (
  schemas: Map<string, Schema>,
  value: Schema,
  shown: Json,
  request: boolean,
): void => {
  const target = resolved(schemas, value);

  if (!target) return;

  if (target.items && Array.isArray(shown)) {
    for (const item of shown) complete(schemas, target.items, item, request);

    return;
  }

  const object = jsonObject.safeParse(shown);

  if (!object.success || !target.properties) return;

  for (const [name, field] of Object.entries(object.data)) {
    const property = target.properties[name];

    if (!property) {
      if (request && field !== null) target.properties[name] = inferred(field);

      continue;
    }

    if (field === null) {
      if (!request) property.nullable = true;

      continue;
    }

    complete(schemas, property, field, request);
  }
};

// A required properties table: `Property | Required | Notes`.
const isRequired = (table: Table) =>
  /property/i.test(table.headers[0] ?? "") && /^required$/i.test(table.headers[1] ?? "");

/** What one create or update shows of its body: required properties tables and samples. */
interface Write {
  method: string;
  resource: string;
  tables: { label: string | null; table: Table }[];
  samples: Json[];
}

/** The objects a sample holds at a path of properties, through lists. */
const objectsAt = (shown: Json, path: string[]): { [name: string]: Json }[] => {
  if (Array.isArray(shown)) return shown.flatMap((item) => objectsAt(item, path));

  const object = jsonObject.safeParse(shown);

  if (!object.success) return [];

  const [first, ...rest] = path;

  if (first === undefined) return [object.data];
  const field = object.data[first];

  return field === undefined ? [] : objectsAt(field, rest);
};

/**
 * The body schema of a create or update: a copy of the resource's schemas
 * that requires the fields its required properties tables name, such as
 * `InvoiceCreate` with `InvoiceCreateAddress`. A field that a request sample
 * leaves out stays optional, as the page shows it can be. An update requires
 * the version that optimistic locking checks.
 */
const writeSchema = (schemas: Map<string, Schema>, write: Write) => {
  const { resource, tables, samples } = write;
  const root = `${resource}${write.method === "PUT" ? "Update" : "Create"}`;
  // The copy of each schema the body requires fields of, by the original's name.
  const copies = new Map<string, string>();

  const copy = (original: string) => {
    const made = copies.get(original);

    if (made) return made;

    if ([...copies.values()].includes(original)) return original;
    const name = `${root}${original.startsWith(resource) ? original.slice(resource.length) : original}`;
    const source = schemas.get(original);

    if (!source) throw new Error(`${root} refers to the unknown ${original}`);

    if (schemas.has(name)) throw new Error(`${name} is already a schema`);
    schemas.set(name, structuredClone(source));
    copies.set(original, name);

    return name;
  };

  // Whether a label names a property, such as "Tax Condition Required
  // Properties" naming `taxConditions`.
  const names = (label: string, name: string) => {
    const key = labelWords(label)
      .filter((word) => !/^required$/i.test(word))
      .join("")
      .toLowerCase();

    const value = name.toLowerCase();

    return [key, `${key}s`, `${key}es`].includes(value) || `${value}s` === key;
  };

  // The properties a label names, such as "Tax Condition Required
  // Properties" naming `taxConditions`, as paths of property names. A label
  // may name the property, the properties on the way, such as "Company Contact
  // Person Details" for `company.contactPersons`, or the schema the property
  // holds, such as "Address Details" for the billing and shipping addresses.
  // A named property holds every field the table lists.
  const pathsOf = (label: string, fields: string[]) => {
    const start = schemas.get(resource);
    const queue: { schema: Schema; path: string[] }[] = start ? [{ schema: start, path: [] }] : [];
    const visited = new Set<Schema>();
    const found: string[][] = [];

    for (const { schema, path } of queue) {
      if (visited.has(schema)) continue;
      visited.add(schema);

      for (const [name, property] of Object.entries(schema.properties ?? {})) {
        const held = property.items ?? property;
        const inner = resolved(schemas, held);
        const schemaName = held.$ref?.slice(schemaPrefix.length).replace(resource, "") ?? "";

        const candidates = [name, [...path, name].join(""), schemaName];

        if (
          candidates.some((value) => names(label, value)) &&
          fields.every((field) => Object.hasOwn(inner?.properties ?? {}, field))
        )
          found.push([...path, name]);

        if (inner) queue.push({ schema: inner, path: [...path, name] });
      }
    }

    return found;
  };

  // The copied schema at a path, copying each schema on the way.
  const copied = (path: string[]) => {
    let current = schemas.get(copy(resource));

    for (const name of path) {
      const property = current?.properties?.[name];

      if (!property) throw new Error(`${root} has no ${path.join(".")}`);
      const inner = property.items ?? property;

      if (inner.$ref) inner.$ref = `${schemaPrefix}${copy(inner.$ref.slice(schemaPrefix.length))}`;

      current = resolved(schemas, inner);
    }

    if (!current) throw new Error(`${root} has no ${path.join(".")}`);

    return current;
  };

  const requireField = (schema: Schema, field: string) => {
    const property = schema.properties?.[field];

    if (!schema.properties || !property)
      throw new Error(`${root} requires ${field}, which it does not have`);

    // Lexware marks the version read-only, but a create and an update send it.
    const { readOnly: _, ...sent } = property;
    schema.properties[field] = sent;
    schema.required = [...new Set([...(schema.required ?? []), field])];
  };

  // The fields the body's own required properties table lists.
  const rootFields = tables.flatMap(({ label, table }) =>
    label === null ? table.rows.map((cells) => text(cells[0] ?? "")) : [],
  );

  for (const { label, table } of tables) {
    const rows = table.rows.map((cells) => ({
      field: text(cells[0] ?? ""),
      required: /^yes$/i.test(text(cells[1] ?? "")),
    }));

    let paths =
      label === null
        ? [[]]
        : pathsOf(
            label,
            rows.map(({ field }) => field),
          );

    // A required object the properties tables leave out, such as a delivery
    // note's shipping conditions, is sent with the fields its table lists.
    const listed = label === null ? undefined : rootFields.find((field) => names(label, field));
    const body = schemas.get(copy(resource));

    if (!paths.length && listed && body?.properties && !body.properties[listed]) {
      body.properties[listed] = {
        type: "object",
        additionalProperties: true,
        properties: Object.fromEntries(rows.map(({ field }) => [field, {}] as const)),
      };

      paths = [[listed]];
    }

    if (!paths.length) throw new Error(`"${label}" names no property of ${resource}`);

    const objects = paths.flatMap((path) => samples.flatMap((shown) => objectsAt(shown, path)));

    for (const path of paths) {
      const schema = copied(path);

      for (const { field, required } of rows)
        if (required && objects.every((object) => Object.hasOwn(object, field)))
          requireField(schema, field);
    }
  }

  if (write.method === "PUT") {
    const schema = copied([]);

    if (schema.properties?.["version"]) requireField(schema, "version");
  }

  return schemas.has(root) ? root : resource;
};

/** The OpenAPI description of the API the page describes. */
export const describe = (html: string, rules: Rules = { resources, results }) => {
  const all = sections(blocks(html));
  const byId = new Map(all.map((section) => [section.id, section]));

  const anchors = new Map(
    all.flatMap((section) =>
      section.blocks.flatMap((block) =>
        block.kind === "table" && block.anchor && isProperties(block.table)
          ? [[block.anchor, block.table] as const]
          : [],
      ),
    ),
  );

  const schemas = new Map<string, Schema>(Object.entries(fixedSchemas));

  for (const [id, name] of Object.entries(rules.resources)) {
    const section = byId.get(id);

    if (!section) throw new Error(`Lexware's API reference no longer has the section ${id}`);

    resourceSchemas(name, section.blocks, anchors, schemas);
  }

  // The paging section describes the parameters and the page every paged list shares.
  const pagingSection = byId.get("paging-of-resources");

  if (!pagingSection) throw new Error("Lexware's API reference no longer describes paging");

  const pagingParameters = new Map(
    pagingSection.blocks.flatMap((block) =>
      block.kind === "table" && /^parameter$/i.test(block.table.headers[0]?.trim() ?? "")
        ? block.table.rows.flatMap((cells) => {
            const parameter = row(cells);

            if (!parameter) return [];

            const value: Parameter = {
              name: parameter.name,
              in: "query",
              required: false,
              description: parameter.description,
              schema: scalar(parameter.type, parameter.description),
            };

            return [[parameter.name, value] as const];
          })
        : [],
    ),
  );

  // Each paged list's page holds its own items.
  const page = new Map<string, Schema>();
  resourceSchemas("Page", pagingSection.blocks, anchors, page);

  const pageProperties = page.get("Page")?.properties;

  if (!pageProperties) throw new Error("Lexware's API reference no longer describes a page");

  for (const { result } of Object.values(rules.results))
    if ("page" in result)
      schemas.set(`${result.page}Page`, {
        type: "object",
        properties: {
          ...pageProperties,
          content: {
            type: "array",
            items: ref(result.page),
            description: "The items of the current page.",
          },
        },
      });

  const paths = new Map<string, Map<string, OperationObject>>();
  const seen = new Set<string>();
  const writes = new Map<string, Write>();

  for (const section of all) {
    // One section may show an operation twice, such as the next recurring
    // template as an example of paging.
    const byOperation = new Map<string, Line[]>();

    for (const block of section.blocks) {
      const line = block.kind === "text" ? requestLine(block.html) : null;

      if (!line) continue;

      const key = `${line.method} ${line.path}`;
      byOperation.set(key, [...(byOperation.get(key) ?? []), line]);
    }

    for (const [key, found] of byOperation) {
      const rule = rules.results[key];

      if (!rule) throw new Error(`Lexware's API reference describes ${key}, which has no result`);

      seen.add(key);
      const [method = "", path = ""] = key.split(" ");

      // A section's samples and required properties belong to its operation
      // when it shows only one.
      const own = byOperation.size === 1 ? section.blocks : [];

      for (const block of own) {
        if (block.kind !== "sample") continue;

        if (block.request && rule.body && rule.body !== "upload")
          complete(schemas, ref(rule.body), block.value, true);

        const answer = resultSchema(rule.result);

        if (!block.request && answer) complete(schemas, answer, block.value, false);
      }

      if (rule.body && rule.body !== "upload") {
        const write = writes.get(key) ?? { method, resource: rule.body, tables: [], samples: [] };
        writes.set(key, write);

        for (const block of own) {
          if (block.kind === "sample" && block.request) write.samples.push(block.value);

          if (block.kind === "table" && isRequired(block.table))
            write.tables.push({ label: block.label, table: block.table });
        }
      }

      const item = paths.get(path) ?? new Map<string, OperationObject>();
      paths.set(path, item);

      // A parameter is required when every line of the operation requires it.
      const perLine = found.map((line) => lineParameters(line.query));

      const named = [...new Set(perLine.flatMap((names) => [...names.keys()]))].map(
        (name) => [name, perLine.every((names) => names.get(name) === true)] as const,
      );

      const tables = tableParameters(section.blocks, pagingParameters);

      const parameters: Parameter[] = [
        ...tables,
        ...named.flatMap(([name, required]): Parameter[] => {
          if (tables.some((parameter) => parameter.name === name)) return [];

          const known = pagingParameters.get(name);

          return [
            {
              name,
              in: "query",
              required,
              description: known?.description ?? "",
              schema:
                name === "finalize" ? { type: "boolean" } : (known?.schema ?? { type: "string" }),
            },
          ];
        }),
      ];

      // A paged list takes the paging parameters it does not describe itself.
      const paged =
        method === "GET" &&
        "page" in rule.result &&
        section.blocks.some(
          (block) => block.kind === "text" && block.html.includes('href="#paging-of-resources"'),
        );

      if (paged)
        for (const [name, parameter] of pagingParameters)
          if (!parameters.some((value) => value.name === name)) parameters.push(parameter);

      const description = prose(section.blocks);
      const existing = item.get(method.toLowerCase());

      // A second section of the same operation, such as pursuing a preceding
      // voucher to an invoice, adds its parameters and its text. A parameter
      // that only one of the sections names is optional.
      if (existing) {
        const names = new Set(existing.parameters.map((parameter) => parameter.name));

        existing.parameters = [
          ...existing.parameters.map((parameter) => ({
            ...parameter,
            required:
              parameter.in !== "query" ||
              (parameter.required &&
                parameters.some((value) => value.name === parameter.name && value.required)),
          })),
          ...parameters.flatMap((parameter) =>
            names.has(parameter.name) ? [] : [{ ...parameter, required: false }],
          ),
        ];

        existing.description = `${existing.description}\n\n${section.title}\n\n${description}`;
        continue;
      }

      const operation: OperationObject = {
        summary: section.title,
        description,
        parameters: [
          ...[...path.matchAll(/\{(\w+)\}/g)].map((match): Parameter => ({
            name: match[1] ?? "",
            in: "path",
            required: true,
            schema: { type: "string" },
          })),
          ...parameters,
        ],
        responses: responseOf(rule.result),
      };

      // Lexware answers JSON when asked for it; downloads take the media type
      // as an input, which the template's rules declare.
      if (!("answer" in rule.result && rule.result.answer === "file"))
        operation.parameters.push({
          name: "Accept",
          in: "header",
          required: true,
          schema: { type: "string", enum: ["application/json"] },
        });

      if (rule.body === "upload") operation.requestBody = uploadBody(path);
      else if (rule.body)
        operation.requestBody = {
          required: true,
          content: { "application/json": { schema: ref(rule.body) } },
        };

      item.set(method.toLowerCase(), operation);
    }
  }

  // Each create and update sends its own body.
  for (const [key, write] of writes) {
    const [method = "", path = ""] = key.split(" ");
    const operation = paths.get(path)?.get(method.toLowerCase());

    if (operation)
      operation.requestBody = {
        required: true,
        content: { "application/json": { schema: ref(writeSchema(schemas, write)) } },
      };
  }

  const missing = Object.keys(rules.results).filter((key) => !seen.has(key));

  if (missing.length)
    throw new Error(`Lexware's API reference no longer describes ${missing.join(", ")}`);

  return {
    openapi: "3.0.3",
    info: { title: "Lexware API", version: "v1" },
    servers: [{ url: server }],
    paths: Object.fromEntries(
      [...paths].map(([path, item]) => [path, Object.fromEntries(item)] as const),
    ),
    components: {
      schemas: Object.fromEntries(schemas),
      securitySchemes: { apiKey: { type: "http", scheme: "bearer" } },
    },
    security: [{ apiKey: [] }],
  };
};

/** The current description, as JSON text. */
export const download = async () => {
  const response = await fetch(docsPage);

  if (!response.ok) throw new Error(`${docsPage} answered HTTP ${response.status}`);

  return JSON.stringify(describe(await response.text()));
};
