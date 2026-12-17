import { useState } from "react";
import ReactMarkdown from "react-markdown";

function CodeBlock({ inline, className, children, ...props }) {
  const [copied, setCopied] = useState(false);
  const text = String(children).replace(/\n$/, "");

  if (inline) {
    return (
      <code
        className="px-1.5 py-0.5 rounded bg-slate-200 text-emerald-800 dark:bg-slate-800 dark:text-emerald-300 text-xs font-mono"
        {...props}
      >
        {children}
      </code>
    );
  }

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div className="relative group my-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-900 dark:bg-slate-950 overflow-hidden">
      <button
        type="button"
        onClick={handleCopy}
        className="absolute top-2 right-2 px-2 py-1 text-[11px] font-medium rounded bg-slate-700 hover:bg-slate-600 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-100 border border-slate-500 dark:border-slate-600 transition cursor-pointer"
      >
        {copied ? "Copied" : "Copy"}
      </button>
      <pre className="p-3.5 overflow-x-auto text-xs leading-relaxed text-slate-100">
        <code className={className} {...props}>
          {text}
        </code>
      </pre>
    </div>
  );
}

export default function MarkdownOutput({ content }) {
  return (
    <div className="text-sm leading-relaxed text-slate-800 dark:text-slate-100 space-y-2">
      <ReactMarkdown
        components={{
          code: CodeBlock,
          a: ({ href, children, ...props }) => (
            <a
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              className="text-sky-600 hover:text-sky-700 dark:text-sky-400 dark:hover:text-sky-300 underline underline-offset-2"
              {...props}
            >
              {children}
            </a>
          ),
          ul: ({ children }) => <ul className="list-disc pl-5 space-y-1">{children}</ul>,
          ol: ({ children }) => <ol className="list-decimal pl-5 space-y-1">{children}</ol>,
          h1: ({ children }) => <h1 className="text-base font-semibold mt-3 mb-1">{children}</h1>,
          h2: ({ children }) => <h2 className="text-sm font-semibold mt-3 mb-1">{children}</h2>,
          h3: ({ children }) => <h3 className="text-sm font-medium mt-2 mb-1">{children}</h3>,
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}