import { describe as suite, expect, it } from "vitest";
import { describe, type Rules } from "./openapi.ts";

// A frozen excerpt in the form of Lexware's API reference: a resource whose
// properties link their details or name them in a label, a list of a linked
// object, a list of text and an item that holds itself; a create and a pursue
// section of one operation with its required properties and a request
// sample, a filter table with an answer's sample and the paging section.
const page = `<html><body><ul class="toc"><li>Navigation</li></ul>
<h1 id='quotes-endpoint'>Quotes Endpoint</h1>
<h2 id='quotes-endpoint-quote-properties'>Quote Properties</h2>
<blockquote><p>Sample of a quote</p></blockquote>
<div class="highlight"><pre class="highlight json tab-json"><code>{}</code></pre></div>
<table><thead><tr><th>&nbsp; Property</th><th>Description</th></tr></thead><tbody>
<tr><td>id <br><code>uuid</code></td><td>Unique id.<br><em>Read-only.</em></td></tr>
<tr class="even"><td>title<br><code>string</code></td><td>Title with <code>**bold**</code> &amp; more ✓.</td></tr>
<tr><td><a href="#quotes-address-details">address</a> <br><code>object</code></td><td>The address. For details see below.</td></tr>
<tr><td>price<br><code>object</code></td><td>The price.</td></tr>
<tr><td>lineItems <br><code>list</code></td><td>Each entry is an object of <a href="#quotes-line-item-details">line item</a>.</td></tr>
<tr><td>emails <br><code>list</code></td><td>Each entry is of type string.</td></tr>
<tr><td>status <br><code>enum</code></td><td>Possible values are draft and open.</td></tr>
<tr><td>version <br><code>integer</code></td><td>Version.</td></tr>
</tbody></table>
<div id="quotes-address-details"></div>
<p><strong>Address Details</strong></p>
<table><thead><tr><th>Property</th><th>Description</th></tr></thead><tbody>
<tr><td>city<br><code>string</code></td><td>The city.</td></tr>
</tbody></table>
<p><strong>Price object details</strong></p>
<table><thead><tr><th>Property</th><th>Description</th></tr></thead><tbody>
<tr><td>netAmount<br><code>number</code></td><td>The net amount.</td></tr>
</tbody></table>
<div id="quotes-line-item-details"></div>
<p><strong>Line Items Details</strong></p>
<table><thead><tr><th>Property</th><th>Description</th></tr></thead><tbody>
<tr><td>name<br><code>string</code></td><td>The name.</td></tr>
<tr><td>subItems<br />List of line item <code>object</code>s</td><td>Alternative items.</td></tr>
</tbody></table>
<p><strong>Plans</strong></p>
<table><thead><tr><th>Property</th><th>Description</th></tr></thead><tbody>
<tr><td>BASIC</td><td>A value, not a property.</td></tr>
</tbody></table>
<h2 id='quotes-endpoint-create-a-quote'>Create a Quote</h2>
<div class="highlight"><pre class="highlight shell tab-shell"><code>curl https://api.lexware.io/v1/quotes
-X POST
-d '
{
  "title": "Angebot für Grünflächen ✓",
  "address": { "city": "Köln" },
  "lineItems": [{ "name": "Beratung", "discountPercentage": 0 }]
}
'
</code></pre></div>
<p><code>POST {resourceurl}/v1/quotes[?finalize=true]</code></p>
<p>Quotes are drafts unless <code>finalize</code> is set.</p>
<table><thead><tr><th>Property</th><th>Required</th><th>Notes</th></tr></thead><tbody>
<tr><td>title</td><td>Yes</td><td></td></tr>
<tr><td>address</td><td>Yes</td><td></td></tr>
<tr><td>version</td><td>Yes</td><td>Set to 0</td></tr>
</tbody></table>
<p><strong>Address Required Properties</strong></p>
<table><thead><tr><th>Property</th><th>Required</th><th>Notes</th></tr></thead><tbody>
<tr><td>city</td><td>Yes</td><td></td></tr>
</tbody></table>
<h2 id='quotes-endpoint-pursue-to-a-quote'>Pursue to a Quote</h2>
<p><code>POST {resourceurl}/v1/quotes?precedingSalesVoucherId={id}[&amp;finalize=true]</code></p>
<p>Pursues a preceding voucher.</p>
<h2 id='quotes-endpoint-filtering-quotes'>Filtering Quotes</h2>
<p><code>GET {resourceurl}/v1/quotes?filter_1=value_1&amp;...&amp;filter_n=value_n</code></p>
<p>See <a href="#paging-of-resources">Paging of Resources</a>.</p>
<table><thead><tr><th>Parameter</th><th>Description</th></tr></thead><tbody>
<tr><td>title<br><code>string</code></td><td>Finds quotes by title.</td></tr>
</tbody></table>
<div class="highlight"><pre class="highlight json tab-json"><code>{ "content": [{ "title": "Angebot", "status": null }], "totalPages": 1 }</code></pre></div>
<h2 id='quotes-endpoint-download-a-quote-file'>Download a Quote File</h2>
<p><code>GET {resourceurl}/v1/quotes/{id}/file</code></p>
<table><thead><tr><th>document profile</th><th>*/*</th></tr></thead><tbody>
<tr><td>XRechnung</td><td>.xml</td></tr>
</tbody></table>
<h1 id='paging-of-resources'>Paging of Resources</h1>
<table><thead><tr><th>Parameter</th><th>Name</th><th>Description</th></tr></thead><tbody>
<tr><td>page <br><code>integer</code></td><td>Page</td><td>Pages start at 0.</td></tr>
<tr><td>size <br><code>integer</code></td><td>Size</td><td>Up to 250.</td></tr>
</tbody></table>
<table><thead><tr><th>Property</th><th>Description</th></tr></thead><tbody>
<tr><td>content <br><code>complex</code></td><td>The content.</td></tr>
<tr><td>totalPages <br><code>integer</code></td><td>The number of pages.</td></tr>
</tbody></table>
</body></html>`;

const rules = {
  resources: { "quotes-endpoint-quote-properties": "Quote" },
  results: {
    "POST /v1/quotes": { body: "Quote", result: { answer: "action" } },
    "GET /v1/quotes": { result: { page: "Quote" } },
    "GET /v1/quotes/{id}/file": { result: { answer: "file" } },
  },
} satisfies Rules;

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });

suite("Lexware's API reference as OpenAPI", () => {
  const api = describe(page, rules);

  it("reads properties into schemas, nested by link or label", () => {
    expect(api.components.schemas["Quote"]).toEqual({
      type: "object",
      properties: {
        id: { type: "string", format: "uuid", description: "Unique id.", readOnly: true },
        title: { type: "string", description: "Title with `**bold**` & more ✓." },
        address: { ...ref("QuoteAddress"), description: "The address. For details see below." },
        price: { ...ref("QuotePrice"), description: "The price." },
        lineItems: {
          type: "array",
          items: ref("QuoteLineItem"),
          description: "Each entry is an object of line item.",
        },
        emails: {
          type: "array",
          items: { type: "string" },
          description: "Each entry is of type string.",
        },
        // Enums stay open: the description names the current values.
        // An answer's sample shows the status may be null.
        status: {
          type: "string",
          nullable: true,
          description: "Possible values are draft and open.",
        },
        version: { type: "integer", description: "Version." },
      },
    });
    expect(api.components.schemas["QuoteLineItem"]).toEqual({
      type: "object",
      properties: {
        name: { type: "string", description: "The name." },
        subItems: { type: "array", items: ref("QuoteLineItem"), description: "Alternative items." },
        // A request's sample sends a field the tables leave out.
        discountPercentage: { type: "number" },
      },
    });
    expect(api.components.schemas["QuotePrice"]).toMatchObject({
      properties: { netAmount: { type: "number" } },
    });
    expect(api.components.schemas["QuotePage"]).toEqual({
      type: "object",
      properties: {
        content: {
          type: "array",
          items: ref("Quote"),
          description: "The items of the current page.",
        },
        totalPages: { type: "integer", description: "The number of pages." },
      },
    });
  });

  it("joins an operation's sections and reads its parameters", () => {
    const create = api.paths["/v1/quotes"]?.["post"];

    expect(create).toMatchObject({
      summary: "Create a Quote",
      parameters: [
        { name: "finalize", in: "query", required: false, schema: { type: "boolean" } },
        { name: "Accept", in: "header", required: true },
        { name: "precedingSalesVoucherId", in: "query", required: false },
      ],
      requestBody: { content: { "application/json": { schema: ref("QuoteCreate") } } },
      responses: { "200": { content: { "application/json": { schema: ref("ActionResult") } } } },
    });
    expect(create).toMatchObject({
      description:
        "Quotes are drafts unless `finalize` is set.\n\nProperty | Required | Notes\ntitle | Yes | \naddress | Yes | \nversion | Yes | Set to 0\n\nAddress Required Properties\n\nProperty | Required | Notes\ncity | Yes | \n\nPursue to a Quote\n\nPursues a preceding voucher.",
    });

    expect(api.paths["/v1/quotes"]?.["get"]).toMatchObject({
      parameters: [
        { name: "title", in: "query", required: false, description: "Finds quotes by title." },
        { name: "page", schema: { type: "integer" } },
        { name: "size", schema: { type: "integer" } },
        { name: "Accept", in: "header" },
      ],
      responses: { "200": { content: { "application/json": { schema: ref("QuotePage") } } } },
    });

    const download = api.paths["/v1/quotes/{id}/file"]?.["get"];
    expect(download).toMatchObject({
      parameters: [{ name: "id", in: "path", required: true }],
      responses: {
        "200": { content: { "*/*": { schema: { type: "string", format: "binary" } } } },
      },
    });
    expect(download).toMatchObject({ description: "document profile | */*\nXRechnung | .xml" });
  });

  it("requires the fields a create's tables and every request sample name", () => {
    // The sample leaves out the version, which stays optional.
    expect(api.components.schemas["QuoteCreate"]).toMatchObject({
      required: ["title", "address"],
      properties: { address: { $ref: "#/components/schemas/QuoteCreateAddress" } },
    });
    expect(api.components.schemas["QuoteCreateAddress"]).toMatchObject({ required: ["city"] });
    // The resource itself requires nothing, as answers may leave out any field.
    expect(api.components.schemas["Quote"]).not.toHaveProperty("required");
    expect(api.components.schemas["QuoteAddress"]).not.toHaveProperty("required");
  });

  it("stops when the page and the results no longer match", () => {
    const { "GET /v1/quotes": _, ...partial } = rules.results;

    expect(() => describe(page, { ...rules, results: partial })).toThrow(
      "Lexware's API reference describes GET /v1/quotes, which has no result",
    );
    expect(() =>
      describe(page, {
        ...rules,
        results: { ...rules.results, "DELETE /v1/quotes/{id}": { result: { answer: "none" } } },
      }),
    ).toThrow("Lexware's API reference no longer describes DELETE /v1/quotes/{id}");
    expect(() =>
      describe(page.replace("<h1 id='paging-of-resources'>", "<h1 id='paging'>"), rules),
    ).toThrow("Lexware's API reference no longer describes paging");
    expect(() =>
      describe(
        page.replace("<td>version <br><code>integer</code></td>", "<td>version</td>"),
        rules,
      ),
    ).toThrow("A property of Quote no longer reads as one");
    expect(() =>
      describe(
        page.replace("<strong>Address Required Properties</strong>", "<strong>Addr</strong>"),
        rules,
      ),
    ).toThrow('"Addr" names no property of Quote');
    expect(() => describe("<html></html>", rules)).toThrow(
      "Lexware's API reference no longer has its sections",
    );
  });
});
