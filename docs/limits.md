# Limits and verification

## What the current version does

The local server exposes one read-only tool, `read_large_pdf(path)`, for a PDF in a public Dock directory. It downloads the source to temporary storage, verifies the content length and strong ETag against Dock's metadata, and uses Poppler `pdftotext` to return at most 128 KiB of extracted text.

| Area | Current behavior |
| --- | --- |
| Input format | PDF only |
| Source visibility | Public Dock files only |
| Default admission cap | 512 MiB (`PARSER_MAX_SOURCE_BYTES`) |
| Returned text | At most 128 KiB |
| OCR | Not included; scanned PDFs may return no text |
| Encryption | Encrypted or password-protected PDFs may fail |
| Office formats | Not implemented in this local server |
| Concurrency | One parse at a time by default |
| Persistence | No job database; files/results are not retained after the request |

## A configured cap is not a tested maximum

The default 512 MiB value is only an input admission cap. Actual parsing depends on the PDF structure, Poppler version, host CPU/RAM, container memory cap, temporary storage, concurrency and timeouts. A file below the cap can still fail. Do not claim general 500 MiB or 1 GiB support based only on this configuration.

The current baseline is that Cloudflare Workers isolates have a 128 MiB memory limit, and Dock's production test on a 212,347,296-byte text PDF failed in the Worker route. PDF.js 5.4.394 Range mode still allocates a `Uint8Array` sized to the source length inside an isolate. In a local sandbox, Poppler extracted the first 128 KiB from that same 212,347,296-byte sample in about 0.6 seconds, then stopped at the configured output cap. This was a local parser check against an already-present file—not a Docker/HTTP end-to-end run or a full-document parse.

## Test status

The repository test suite covers:

- MCP initialize, tool listing and tool-call response shape
- Host, Origin and Bearer-token checks
- relative-path restrictions and path traversal rejection
- fixed Dock origin, strong ETag binding and exact streamed byte count
- a generated small PDF parsed by Poppler

The following remain unverified as release claims:

- downloading and parsing the 212,347,296-byte production PDF through the server's Dock HTTP/ETag path, and parsing it to completion
- real 250 MiB and 500 MiB PDFs with varied fonts, images, page counts and object layouts
- concurrent large jobs, disk-full behavior and host restart during parsing
- OCR, Office documents, private/protected Dock files or remote multi-user hosting

Before raising the default cap or describing a size as supported, run the actual file corpus on the target host and record the file hash, parser version, container memory/CPU limits, peak RSS, temporary disk use, elapsed time, result completeness and concurrency. Keep the test corpus private if it contains private documents.
