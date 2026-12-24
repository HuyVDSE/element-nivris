/*
Copyright 2026 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import React, { useMemo } from "react";

import { parseMarkdown, type Block, type Inline } from "../nivris/markdown";

type RenderCite = (index: number) => React.ReactNode;

const InlineNodes: React.FC<{ nodes: Inline[]; cite: RenderCite }> = ({ nodes, cite }) => (
    <>
        {nodes.map((n, i) => {
            switch (n.type) {
                case "text":
                    return <React.Fragment key={i}>{n.text}</React.Fragment>;
                case "code":
                    return <code key={i}>{n.text}</code>;
                case "cite":
                    return <React.Fragment key={i}>{cite(n.index)}</React.Fragment>;
                case "link":
                    return (
                        <a key={i} href={n.href} title={n.href} target="_blank" rel="noreferrer noopener">
                            <InlineNodes nodes={n.children} cite={cite} />
                        </a>
                    );
                default: {
                    const Tag = n.type;
                    return (
                        <Tag key={i}>
                            <InlineNodes nodes={n.children} cite={cite} />
                        </Tag>
                    );
                }
            }
        })}
    </>
);

const Blocks: React.FC<{ blocks: Block[]; cite: RenderCite }> = ({ blocks, cite }) => (
    <>
        {blocks.map((b, i) => {
            switch (b.type) {
                case "heading": {
                    // The dialog has its own title, so answers start at h3.
                    const Tag = b.level <= 2 ? "h3" : "h4";
                    return (
                        <Tag key={i}>
                            <InlineNodes nodes={b.children} cite={cite} />
                        </Tag>
                    );
                }
                case "paragraph":
                    return (
                        <p key={i}>
                            <InlineNodes nodes={b.children} cite={cite} />
                        </p>
                    );
                case "code":
                    return (
                        <pre key={i}>
                            <code>{b.text}</code>
                        </pre>
                    );
                case "quote":
                    return (
                        <blockquote key={i}>
                            <Blocks blocks={b.blocks} cite={cite} />
                        </blockquote>
                    );
                case "rule":
                    return <hr key={i} />;
                case "list": {
                    const items = b.items.map((item, k) => (
                        <li key={k}>
                            <InlineNodes nodes={item.children} cite={cite} />
                            <Blocks blocks={item.blocks} cite={cite} />
                        </li>
                    ));
                    return b.ordered ? (
                        <ol key={i} start={b.start}>
                            {items}
                        </ol>
                    ) : (
                        <ul key={i}>{items}</ul>
                    );
                }
                case "table":
                    return (
                        <div key={i} className="mx_NivrisMarkdown_table">
                            <table>
                                <thead>
                                    <tr>
                                        {b.head.map((cell, c) => (
                                            <th key={c}>
                                                <InlineNodes nodes={cell} cite={cite} />
                                            </th>
                                        ))}
                                    </tr>
                                </thead>
                                <tbody>
                                    {b.rows.map((row, r) => (
                                        <tr key={r}>
                                            {row.map((cell, c) => (
                                                <td key={c}>
                                                    <InlineNodes nodes={cell} cite={cite} />
                                                </td>
                                            ))}
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    );
            }
        })}
    </>
);

/** Renders an AI answer's Markdown. `cite` draws the [[k]] markers. */
const MarkdownText: React.FC<{ text: string; cite: RenderCite }> = ({ text, cite }) => {
    const blocks = useMemo(() => parseMarkdown(text), [text]);
    return (
        <div className="mx_NivrisMarkdown">
            <Blocks blocks={blocks} cite={cite} />
        </div>
    );
};

export default MarkdownText;
