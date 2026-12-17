/**
 * Markdown for notes and journal entries. react-markdown builds React elements and never renders raw HTML,
 * so user text can't inject markup. Two local-first rules on top:
 *  - images load only from this app's attachments (an external image URL would be a request off the LAN);
 *    anything else shows as a plain link the user can choose to open,
 *  - links are limited to http(s), mailto and same-site paths, and external ones open in a new tab.
 */
import type { MouseEvent, ReactNode } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import { useRouter } from '@tanstack/react-router';
import remarkGfm from 'remark-gfm';
import { cn } from '@/lib/utils';

const LOCAL_IMAGE = /^\/api\/v1\/attachments\/[\w-]+\/file$/;
const SAFE_LINK = /^(https?:|mailto:|\/(?!\/)|#)/i;

const components: Components = {
  img: ({ src, alt }) =>
    typeof src === 'string' && LOCAL_IMAGE.test(src) ? (
      <img
        src={src}
        alt={alt ?? ''}
        loading="lazy"
        className="my-2 max-h-96 max-w-full rounded-md border border-border"
      />
    ) : (
      <span className="text-muted">[image: {alt || 'external image not loaded'}]</span>
    ),
  a: ({ href, children }) => {
    if (!href || !SAFE_LINK.test(href)) return <span>{children}</span>;
    const external = /^https?:/i.test(href);
    if (href.startsWith('/')) return <InternalLink href={href}>{children}</InternalLink>;
    return (
      <a
        href={href}
        className="text-accent underline-offset-2 hover:underline"
        {...(external ? { target: '_blank', rel: 'noopener noreferrer' } : {})}
      >
        {children}
      </a>
    );
  },
};

/** Same-site links (e.g. wiki [[refs]]) navigate inside the app instead of reloading the page. */
export function InternalLink({ href, children }: { href: string; children: ReactNode }) {
  const router = useRouter();
  const go = (e: MouseEvent) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault();
    void router.navigate({ href });
  };
  return (
    <a href={href} onClick={go} className="text-accent underline-offset-2 hover:underline">
      {children}
    </a>
  );
}

export function Markdown({ children, className }: { children: string; className?: string }) {
  return (
    <div
      className={cn(
        'space-y-2 text-sm leading-relaxed [&_code]:rounded [&_code]:bg-panel-2 [&_code]:px-1 [&_h1]:text-base [&_h1]:font-semibold [&_h2]:text-sm [&_h2]:font-semibold [&_h3]:font-semibold [&_li]:ml-5 [&_ol]:list-decimal [&_pre]:overflow-x-auto [&_pre]:rounded-md [&_pre]:bg-panel-2 [&_pre]:p-2 [&_table]:text-xs [&_td]:border [&_td]:border-border [&_td]:px-2 [&_th]:border [&_th]:border-border [&_th]:px-2 [&_ul]:list-disc [&_blockquote]:border-l-2 [&_blockquote]:border-border [&_blockquote]:pl-3 [&_blockquote]:text-muted',
        className,
      )}
    >
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components} skipHtml>
        {children}
      </ReactMarkdown>
    </div>
  );
}
