import { McpAgent } from "agents/mcp";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

// Cloudflare types
interface Env {
	AI: any;
	BLOG_CONTENT: R2Bucket;
	VECTOR_INDEX: any;
	MCP_OBJECT: DurableObjectNamespace;
}

interface ExecutionContext {
	waitUntil(promise: Promise<any>): void;
	passThroughOnException(): void;
}

// Define types for our environment
interface BlogDocument {
  title: string;
  slug: string;
  content: string;
  domain?: string;
  url: string;
  lastModified?: string;
}

// Blog MCP Server using McpAgent (stateless for authless mode)
export class BlogMCPServer extends McpAgent {
	server = new McpServer({
		name: "Blog Search MCP Server",
		version: "1.0.0",
	});

	async init() {
		// Tool for vector search
		this.server.tool(
			"search-blog-documents",
			{
				query: z.string().describe("Search query for finding relevant documents"),
				domain: z.string().optional().describe("Optional domain filter"),
				maxResults: z.number().min(1).max(20).default(10).describe("Maximum number of results")
			},
			async ({ query, domain, maxResults = 10 }) => {
				try {
					const results = await this.env.AI.autorag("blog-deep").search({
						query,
						max_num_results: maxResults,
						score_threshold: 0.7,
						filters: domain ? this.createDomainFilter(domain) : undefined
					});

					// Process results into a more readable format
					const documents = (results?.matches || []).map((match: any) => {
						const metadata = match.metadata || {};
						return {
							title: metadata.title || "Untitled",
							slug: metadata.slug || "",
							content: match.text || "",
							domain: metadata.domain,
							url: metadata.domain ? `https://${metadata.domain}/n/${metadata.slug}` : `/n/${metadata.slug}`,
							score: match.score
						};
					});

					const response = `Found ${documents.length} relevant documents:\n\n` +
						documents.map((doc: any, index: number) => 
							`${index + 1}. **${doc.title}** (Score: ${doc.score?.toFixed(2)})\n` +
							`   Domain: ${doc.domain || 'Unknown'}\n` +
							`   URL: ${doc.url}\n` +
							`   Content: ${doc.content.substring(0, 200)}...\n`
						).join('\n');

					return {
						content: [{ type: "text", text: response }],
					};
				} catch (error) {
					return {
						content: [{ type: "text", text: `Search failed: ${error instanceof Error ? error.message : 'Unknown error'}` }],
					};
				}
			}
		);

		// Tool for getting specific document
		this.server.tool(
			"get-blog-document",
			{
				slug: z.string().describe("Document slug (filename without extension)"),
				domain: z.string().optional().describe("Optional domain filter")
			},
			async ({ slug, domain }) => {
				try {
					// Try to get document from R2
					const docKey = domain ? `${domain}/${slug}.md` : `${slug}.md`;
					const object = await this.env.BLOG_CONTENT.get(docKey);
					
					if (!object) {
						return {
							content: [{ type: "text", text: `Document with slug "${slug}" not found` }],
						};
					}

					const content = await object.text();
					const { title, cleanContent } = this.parseDocument(content);
					
					return {
						content: [{ 
							type: "text", 
							text: `# ${title}\n\n${cleanContent}` 
						}],
					};
				} catch (error) {
					return {
						content: [{ type: "text", text: `Failed to get document: ${error instanceof Error ? error.message : 'Unknown error'}` }],
					};
				}
			}
		);
	}

	private createDomainFilter(domain: string) {
		return {
			must: [
				{
					field: "domain",
					operator: "eq",
					value: domain
				}
			]
		};
	}

	private parseDocument(content: string) {
		const lines = content.split('\n');
		let title = 'Untitled';
		let lastModified = undefined;
		let cleanContent = content;

		// Extract title from first # heading
		const titleLine = lines.find(line => line.trim().startsWith('# '));
		if (titleLine) {
			title = titleLine.replace(/^#\s*/, '').trim();
		}

		// Try to parse frontmatter for lastModified
		if (lines[0]?.trim() === '---') {
			const frontmatterEnd = lines.findIndex((line, index) => index > 0 && line.trim() === '---');
			if (frontmatterEnd > 0) {
				const frontmatter = lines.slice(1, frontmatterEnd).join('\n');
				const modifiedMatch = frontmatter.match(/lastModified:\s*(.+)/);
				if (modifiedMatch) {
					lastModified = modifiedMatch[1].trim();
				}
				cleanContent = lines.slice(frontmatterEnd + 1).join('\n').trim();
			}
		}

		return { title, lastModified, cleanContent };
	}
}

export default {
	fetch(request: Request, env: Env, ctx: ExecutionContext) {
		const url = new URL(request.url);

		// Handle MCP SSE endpoint  
		if (url.pathname.startsWith("/sse")) {
			return BlogMCPServer.serveSSE("/sse").fetch(request, env, ctx);
		}

		// Handle MCP JSON-RPC endpoint
		if (url.pathname.startsWith("/mcp")) {
			return BlogMCPServer.serve("/mcp").fetch(request, env, ctx);
		}

		// Handle root path with simple info
		if (url.pathname === "/") {
			return new Response(`
				<html>
					<head>
						<title>Blog MCP Server</title>
						<meta charset="utf-8">
						<meta name="viewport" content="width=device-width, initial-scale=1">
						<style>
							body { font-family: system-ui, -apple-system, sans-serif; max-width: 800px; margin: 2rem auto; padding: 0 1rem; line-height: 1.6; }
							code { background: #f5f5f5; padding: 0.2rem 0.4rem; border-radius: 3px; font-family: 'Monaco', 'Courier New', monospace; }
							pre { background: #f5f5f5; padding: 1rem; border-radius: 5px; overflow-x: auto; }
							h1 { color: #2563eb; }
							.endpoint { margin: 1rem 0; }
							.tools { margin: 1.5rem 0; }
							.connection { background: #e7f3ff; padding: 1rem; border-radius: 5px; margin: 1.5rem 0; }
						</style>
					</head>
					<body>
						<h1>Blog MCP Server</h1>
						<p>MCP Server для поиска по блогу работает! ✅</p>
						
						<div class="endpoint">
							<p><strong>Эндпоинты:</strong></p>
							<ul>
								<li>SSE Endpoint: <code>/sse</code></li>
								<li>JSON-RPC Endpoint: <code>/mcp</code></li>
							</ul>
						</div>

						<div class="tools">
							<p><strong>Доступные инструменты:</strong></p>
							<ul>
								<li><strong>search-blog-documents</strong> - Векторный поиск документов</li>
								<li><strong>get-blog-document</strong> - Получение конкретного документа</li>
							</ul>
						</div>

						<div class="connection">
							<p><strong>Для подключения используйте:</strong></p>
							<pre><code>npx mcp-remote https://mcp.akbuzat.net/sse</code></pre>
							
							<p><strong>Конфигурация для Claude Desktop:</strong></p>
							<pre><code>{
  "mcpServers": {
    "blog-search": {
      "command": "npx",
      "args": ["mcp-remote", "https://mcp.akbuzat.net/sse"]
    }
  }
}</code></pre>
						</div>

						<p><small>Powered by Cloudflare Workers + AutoRAG</small></p>
					</body>
				</html>
			`, {
				headers: { "Content-Type": "text/html; charset=utf-8" }
			});
		}

		return new Response("Not found", { status: 404 });
	},
};