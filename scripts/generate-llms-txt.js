#!/usr/bin/env node
/**
 * Generate LLM-optimized plain-text/Markdown files directly from frontend/*.html.
 *
 * Outputs (in frontend/):
 *   - llms.txt       (llmstxt.org index with summaries and links)
 *   - llms-full.txt  (complete site content compiled into a single Markdown document)
 *   - index.txt      (home page content)
 *   - use-cases.txt  (use cases content)
 *   - blog.txt       (blog posts content)
 *   - privacy.txt    (privacy policy content)
 *   - <slug>.txt     (any additional *.html page added to frontend/)
 *
 * Usage:
 *   node scripts/generate-llms-txt.js          # Generate/update all .txt files
 *   node scripts/generate-llms-txt.js --check  # Exit 1 if any .txt file is out of sync
 */

'use strict';

const fs = require('fs');
const path = require('path');

const ROOT_DIR = path.resolve(__dirname, '..');
const FRONTEND_DIR = path.join(ROOT_DIR, 'frontend');
const SITE_ORIGIN = 'https://myopenclawagent.com';

const VOID_TAGS = new Set([
    'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input',
    'link', 'meta', 'param', 'source', 'track', 'wbr',
]);

const RAW_TEXT_TAGS = new Set(['script', 'style']);

const BLOCK_TAGS = new Set([
    'address', 'article', 'aside', 'blockquote', 'div', 'dl', 'dd', 'dt',
    'fieldset', 'figcaption', 'figure', 'footer', 'form', 'h1', 'h2', 'h3',
    'h4', 'h5', 'h6', 'header', 'hr', 'li', 'main', 'nav', 'ol', 'p',
    'pre', 'section', 'table', 'tr', 'ul',
]);

const NAMED_ENTITIES = {
    amp: '&',
    lt: '<',
    gt: '>',
    quot: '"',
    apos: "'",
    nbsp: ' ',
    mdash: '—',
    ndash: '–',
    rsquo: '’',
    lsquo: '‘',
    rdquo: '”',
    ldquo: '“',
    hellip: '…',
    rarr: '→',
    larr: '←',
    uarr: '↑',
    darr: '↓',
    copy: '©',
    reg: '®',
    trade: '™',
    bull: '•',
    middot: '·',
    times: '×',
    check: '✓',
};

function decodeEntities(str) {
    if (!str) return '';
    return str.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (full, entity) => {
        if (entity.startsWith('#x') || entity.startsWith('#X')) {
            const code = parseInt(entity.slice(2), 16);
            return Number.isFinite(code) ? String.fromCodePoint(code) : full;
        }
        if (entity.startsWith('#')) {
            const code = parseInt(entity.slice(1), 10);
            return Number.isFinite(code) ? String.fromCodePoint(code) : full;
        }
        return Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, entity)
            ? NAMED_ENTITIES[entity]
            : full;
    });
}

function parseAttributes(attrString) {
    const attrs = {};
    const attrRegex = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
    let match;
    while ((match = attrRegex.exec(attrString)) !== null) {
        const name = match[1].toLowerCase();
        const value = match[2] ?? match[3] ?? match[4] ?? '';
        attrs[name] = decodeEntities(value);
    }
    return attrs;
}

function parseHtml(html) {
    const root = { type: 'element', tag: 'root', attrs: {}, children: [] };
    const stack = [root];
    let pos = 0;
    const len = html.length;

    while (pos < len) {
        const current = stack[stack.length - 1];

        if (RAW_TEXT_TAGS.has(current.tag)) {
            const closeRe = new RegExp(`</${current.tag}\\s*>`, 'i');
            const rest = html.slice(pos);
            const closeMatch = closeRe.exec(rest);
            if (!closeMatch) {
                current.children.push({ type: 'text', value: html.slice(pos) });
                break;
            }
            const raw = rest.slice(0, closeMatch.index);
            if (raw) {
                current.children.push({ type: 'text', value: raw });
            }
            pos += closeMatch.index + closeMatch[0].length;
            stack.pop();
            continue;
        }

        const ltIndex = html.indexOf('<', pos);
        if (ltIndex === -1) {
            const text = html.slice(pos);
            if (text) current.children.push({ type: 'text', value: text });
            break;
        }

        if (ltIndex > pos) {
            current.children.push({ type: 'text', value: html.slice(pos, ltIndex) });
        }

        // Comments
        if (html.startsWith('<!--', ltIndex)) {
            const endComment = html.indexOf('-->', ltIndex + 4);
            pos = endComment === -1 ? len : endComment + 3;
            continue;
        }

        // Doctype or processing instruction
        if (html[ltIndex + 1] === '!' || html[ltIndex + 1] === '?') {
            const gtIndex = html.indexOf('>', ltIndex + 2);
            pos = gtIndex === -1 ? len : gtIndex + 1;
            continue;
        }

        // Find closing '>' respecting quoted attributes
        let gtIndex = ltIndex + 1;
        let quote = null;
        while (gtIndex < len) {
            const ch = html[gtIndex];
            if (quote) {
                if (ch === quote) quote = null;
            } else if (ch === '"' || ch === "'") {
                quote = ch;
            } else if (ch === '>') {
                break;
            }
            gtIndex++;
        }
        if (gtIndex >= len) {
            current.children.push({ type: 'text', value: html.slice(ltIndex) });
            break;
        }

        const tagContent = html.slice(ltIndex + 1, gtIndex).trim();
        pos = gtIndex + 1;

        if (!tagContent) continue;

        if (tagContent.startsWith('/')) {
            const closeTag = tagContent.slice(1).trim().toLowerCase();
            for (let i = stack.length - 1; i > 0; i--) {
                if (stack[i].tag === closeTag) {
                    stack.length = i;
                    break;
                }
            }
            continue;
        }

        const selfClosing = tagContent.endsWith('/');
        const cleanTagContent = selfClosing ? tagContent.slice(0, -1).trim() : tagContent;
        const spaceMatch = /\s/.exec(cleanTagContent);
        const tagName = (spaceMatch ? cleanTagContent.slice(0, spaceMatch.index) : cleanTagContent).toLowerCase();
        const attrRaw = spaceMatch ? cleanTagContent.slice(spaceMatch.index) : '';
        const node = {
            type: 'element',
            tag: tagName,
            attrs: parseAttributes(attrRaw),
            children: [],
        };

        current.children.push(node);
        if (!selfClosing && !VOID_TAGS.has(tagName)) {
            stack.push(node);
        }
    }

    return root;
}

function hasClass(node, className) {
    if (!node || node.type !== 'element' || !node.attrs.class) return false;
    return node.attrs.class.split(/\s+/).includes(className);
}

function findAll(node, predicate, out = []) {
    if (!node || node.type !== 'element') return out;
    for (const child of node.children) {
        if (child.type === 'element') {
            if (predicate(child)) out.push(child);
            findAll(child, predicate, out);
        }
    }
    return out;
}

function findFirst(node, predicate) {
    if (!node || node.type !== 'element') return null;
    for (const child of node.children) {
        if (child.type === 'element') {
            if (predicate(child)) return child;
            const nested = findFirst(child, predicate);
            if (nested) return nested;
        }
    }
    return null;
}

function getRawText(node) {
    if (!node) return '';
    if (node.type === 'text') return decodeEntities(node.value);
    if (RAW_TEXT_TAGS.has(node.tag)) return '';
    if (node.tag === 'br') return '\n';
    return node.children.map(getRawText).join('');
}

function collapseWhitespace(str) {
    return str.replace(/\s+/g, ' ').trim();
}

function getPlainText(node) {
    return collapseWhitespace(getRawText(node));
}

function resolveSiteUrl(href) {
    if (!href) return '';
    if (/^https?:\/\//i.test(href)) return href;
    if (href.startsWith('/')) return `${SITE_ORIGIN}${href}`;
    if (href.startsWith('#')) return `${SITE_ORIGIN}/${href}`;
    return `${SITE_ORIGIN}/${href}`;
}

function formatInlineWrapper(marker, inner) {
    if (!inner) return '';
    const leading = /^\s*/.exec(inner)[0];
    const trailing = /\s*$/.exec(inner)[0];
    const core = inner.trim();
    if (!core) return leading || trailing || '';
    return `${leading}${marker}${core}${marker}${trailing}`;
}

function renderInline(nodes) {
    let out = '';
    for (const node of nodes) {
        if (node.type === 'text') {
            out += decodeEntities(node.value).replace(/\s+/g, ' ');
            continue;
        }
        if (node.type !== 'element' || RAW_TEXT_TAGS.has(node.tag)) continue;

        const tag = node.tag;
        if (tag === 'br') {
            out += '\n';
        } else if (tag === 'strong' || tag === 'b') {
            out += formatInlineWrapper('**', renderInline(node.children));
        } else if (tag === 'em' || tag === 'i') {
            out += formatInlineWrapper('*', renderInline(node.children));
        } else if (tag === 'code') {
            const text = getPlainText(node);
            if (text) {
                const tick = text.includes('`') ? '``' : '`';
                out += `${tick}${text}${tick}`;
            }
        } else if (tag === 'a') {
            const text = collapseWhitespace(renderInline(node.children));
            const href = node.attrs.href;
            if (!text) continue;
            if (href && !href.startsWith('javascript:')) {
                out += `[${text}](${resolveSiteUrl(href)})`;
            } else {
                out += text;
            }
        } else {
            out += renderInline(node.children);
        }
    }
    return out;
}

function renderList(listNode, indentLevel = 0) {
    const ordered = listNode.tag === 'ol';
    const indent = '  '.repeat(indentLevel);
    const lines = [];
    let itemIndex = 1;

    for (const child of listNode.children) {
        if (child.type !== 'element' || child.tag !== 'li') continue;

        const inlineNodes = [];
        const nestedBlocks = [];
        for (const liChild of child.children) {
            if (liChild.type === 'element' && (liChild.tag === 'ul' || liChild.tag === 'ol')) {
                nestedBlocks.push(liChild);
            } else {
                inlineNodes.push(liChild);
            }
        }

        const prefix = ordered ? `${itemIndex}. ` : '- ';
        itemIndex++;
        const text = collapseWhitespace(renderInline(inlineNodes));
        if (text) {
            lines.push(`${indent}${prefix}${text}`);
        }
        for (const nested of nestedBlocks) {
            const nestedMd = renderList(nested, indentLevel + 1);
            if (nestedMd) lines.push(nestedMd);
        }
    }

    return lines.join('\n');
}

function renderCallout(node, baseHeadingLevel) {
    const parts = [];
    for (const child of node.children) {
        if (child.type !== 'element') {
            const text = collapseWhitespace(decodeEntities(child.value));
            if (text) parts.push(text);
            continue;
        }
        if (/^h[1-6]$/.test(child.tag)) {
            const title = collapseWhitespace(renderInline(child.children));
            if (title) parts.push(`**${title}**`);
        } else if (child.tag === 'p') {
            const text = collapseWhitespace(renderInline(child.children));
            if (text) parts.push(text);
        } else if (child.tag === 'ul' || child.tag === 'ol') {
            const listMd = renderList(child, 0);
            if (listMd) parts.push(listMd);
        } else {
            const nested = renderBlocks(child.children, baseHeadingLevel).trim();
            if (nested) parts.push(nested);
        }
    }

    const body = parts.join('\n\n').trim();
    if (!body) return '';
    return body
        .split('\n')
        .map((line) => (line.trim() ? `> ${line}` : '>'))
        .join('\n');
}

function renderBlocks(nodes, baseHeadingLevel = 3) {
    const blocks = [];
    let inlineBuffer = [];

    const flushInline = () => {
        if (!inlineBuffer.length) return;
        const text = collapseWhitespace(renderInline(inlineBuffer));
        inlineBuffer = [];
        if (text) blocks.push(text);
    };

    for (const node of nodes) {
        if (node.type === 'text') {
            inlineBuffer.push(node);
            continue;
        }
        if (node.type !== 'element' || RAW_TEXT_TAGS.has(node.tag)) continue;

        const tag = node.tag;

        if (!BLOCK_TAGS.has(tag)) {
            inlineBuffer.push(node);
            continue;
        }

        flushInline();

        if (tag === 'hr') {
            blocks.push('---');
        } else if (/^h([1-6])$/.test(tag)) {
            const rawLevel = Number(tag[1]);
            // Map h4 inside articles/accordions to baseHeadingLevel (default ###)
            const level = Math.min(6, Math.max(1, baseHeadingLevel + (rawLevel - 4)));
            const text = collapseWhitespace(renderInline(node.children));
            if (text) blocks.push(`${'#'.repeat(level)} ${text}`);
        } else if (tag === 'p') {
            const text = collapseWhitespace(renderInline(node.children));
            if (text) blocks.push(text);
        } else if (tag === 'ul' || tag === 'ol') {
            const listMd = renderList(node, 0);
            if (listMd) blocks.push(listMd);
        } else if (tag === 'pre') {
            const rawCode = getRawText(node).replace(/^\n+|\n+$/g, '');
            if (rawCode) {
                blocks.push(`\`\`\`\n${rawCode}\n\`\`\``);
            }
        } else if (tag === 'blockquote') {
            const inner = renderBlocks(node.children, baseHeadingLevel).trim() || collapseWhitespace(renderInline(node.children));
            if (inner) {
                blocks.push(
                    inner
                        .split('\n')
                        .map((line) => (line.trim() ? `> ${line}` : '>'))
                        .join('\n')
                );
            }
        } else if (hasClass(node, 'pro-tip') || hasClass(node, 'warning-box')) {
            const callout = renderCallout(node, baseHeadingLevel);
            if (callout) blocks.push(callout);
        } else {
            const nested = renderBlocks(node.children, baseHeadingLevel).trim();
            if (nested) blocks.push(nested);
        }
    }

    flushInline();
    return blocks.join('\n\n');
}

function getPageMeta(doc) {
    const titleNode = findFirst(doc, (el) => el.tag === 'title');
    const descMeta = findFirst(
        doc,
        (el) => el.tag === 'meta' && el.attrs.name === 'description' && Boolean(el.attrs.content)
    );
    const ogUrlMeta = findFirst(
        doc,
        (el) => el.tag === 'meta' && el.attrs.property === 'og:url' && Boolean(el.attrs.content)
    );
    return {
        title: titleNode ? getPlainText(titleNode) : 'MyOpenClawAgent',
        description: descMeta ? descMeta.attrs.content.trim() : '',
        url: ogUrlMeta ? ogUrlMeta.attrs.content.trim() : '',
    };
}

function extractHome(doc) {
    const meta = getPageMeta(doc);
    const lines = [];

    const heroBadge = findFirst(doc, (el) => hasClass(el, 'hero-badge'));
    const heroTitle = findFirst(doc, (el) => hasClass(el, 'hero-title'));
    const heroDescs = findAll(doc, (el) => hasClass(el, 'hero-description'));
    const terminalLines = findAll(doc, (el) => hasClass(el, 'terminal-line'));

    lines.push('# MyOpenClawAgent — Home');
    lines.push('');
    lines.push(`Canonical URL: ${SITE_ORIGIN}/`);
    if (meta.description) {
        lines.push('');
        lines.push(`> ${meta.description}`);
    }

    lines.push('');
    lines.push('## Overview');
    lines.push('');
    if (heroBadge) lines.push(`Badge: ${getPlainText(heroBadge)}`);
    if (heroTitle) {
        const titleText = getRawText(heroTitle)
            .split('\n')
            .map(collapseWhitespace)
            .filter(Boolean)
            .join(' ');
        if (titleText) lines.push(`Headline: ${titleText}`);
    }
    for (const p of heroDescs) {
        lines.push('');
        lines.push(collapseWhitespace(renderInline(p.children)));
    }
    if (terminalLines.length) {
        lines.push('');
        lines.push('### Live Agent Example');
        lines.push('');
        lines.push('```');
        for (const tLine of terminalLines) {
            const text = getPlainText(tLine);
            if (text) lines.push(text);
        }
        lines.push('```');
    }

    // Paradigm section
    const paradigm = findFirst(doc, (el) => hasClass(el, 'paradigm'));
    if (paradigm) {
        const h2 = findFirst(paradigm, (el) => el.tag === 'h2');
        const introP = findFirst(paradigm, (el) => el.tag === 'p');
        lines.push('');
        lines.push(`## ${h2 ? getPlainText(h2) : 'The New Paradigm'}`);
        if (introP) {
            lines.push('');
            lines.push(collapseWhitespace(renderInline(introP.children)));
        }
        const compCards = findAll(paradigm, (el) => hasClass(el, 'comparison-card'));
        for (const card of compCards) {
            const header = findFirst(card, (el) => hasClass(el, 'comparison-header'));
            const items = findAll(card, (el) => el.tag === 'li');
            if (header) {
                lines.push('');
                lines.push(`### ${getPlainText(header)}`);
            }
            if (items.length) {
                lines.push('');
                for (const item of items) {
                    const cleanItem = getPlainText(item).replace(/^[×✓]\s*/, '');
                    if (cleanItem) lines.push(`- ${cleanItem}`);
                }
            }
        }
    }

    // Manifesto section
    const manifesto = findFirst(doc, (el) => hasClass(el, 'manifesto'));
    if (manifesto) {
        const h2 = findFirst(manifesto, (el) => el.tag === 'h2');
        const containerP = findFirst(manifesto, (el) => el.tag === 'div' && hasClass(el, 'container'));
        const leadP = containerP ? containerP.children.find((c) => c.type === 'element' && c.tag === 'p') : null;
        lines.push('');
        lines.push(`## ${h2 ? getPlainText(h2) : 'The Operator Manifesto'}`);
        if (leadP) {
            lines.push('');
            lines.push(getPlainText(leadP));
        }
        const cards = findAll(manifesto, (el) => hasClass(el, 'manifesto-card'));
        if (cards.length) lines.push('');
        for (const card of cards) {
            const num = findFirst(card, (el) => hasClass(el, 'manifesto-number'));
            const title = findFirst(card, (el) => el.tag === 'h3');
            const desc = findFirst(card, (el) => el.tag === 'p');
            const label = [num ? getPlainText(num) : '', title ? getPlainText(title) : ''].filter(Boolean).join(' — ');
            lines.push(`- **${label}**: ${desc ? getPlainText(desc) : ''}`);
        }
    }

    // Capabilities section
    const capabilities = findFirst(doc, (el) => el.attrs.id === 'capabilities' || hasClass(el, 'features'));
    if (capabilities) {
        const h2 = findFirst(capabilities, (el) => el.tag === 'h2');
        const headerBox = findFirst(capabilities, (el) => hasClass(el, 'section-header'));
        const leadP = headerBox ? findFirst(headerBox, (el) => el.tag === 'p') : null;
        lines.push('');
        lines.push(`## ${h2 ? getPlainText(h2) : 'Capabilities'}`);
        if (leadP) {
            lines.push('');
            lines.push(getPlainText(leadP));
        }
        const cards = findAll(capabilities, (el) => hasClass(el, 'feature-card'));
        if (cards.length) lines.push('');
        for (const card of cards) {
            const title = findFirst(card, (el) => el.tag === 'h3');
            const desc = findFirst(card, (el) => el.tag === 'p');
            lines.push(`- **${title ? getPlainText(title) : ''}**: ${desc ? getPlainText(desc) : ''}`);
        }
    }

    // About section
    const about = findFirst(doc, (el) => hasClass(el, 'about'));
    if (about) {
        const h2 = findFirst(about, (el) => el.tag === 'h2');
        const headerBox = findFirst(about, (el) => hasClass(el, 'section-header'));
        const leadP = headerBox ? findFirst(headerBox, (el) => el.tag === 'p') : null;
        lines.push('');
        lines.push(`## ${h2 ? getPlainText(h2) : "Who's Behind This"}`);
        if (leadP) {
            lines.push('');
            lines.push(getPlainText(leadP));
        }
        const cards = findAll(about, (el) => hasClass(el, 'about-card'));
        for (const card of cards) {
            const name = findFirst(card, (el) => el.tag === 'h3');
            const role = findFirst(card, (el) => hasClass(el, 'about-role'));
            const bioPs = card.children.filter((c) => c.type === 'element' && c.tag === 'p' && !hasClass(c, 'about-role'));
            lines.push('');
            lines.push(`### ${name ? getPlainText(name) : ''}${role ? ` (${getPlainText(role)})` : ''}`);
            for (const bp of bioPs) {
                lines.push('');
                lines.push(collapseWhitespace(renderInline(bp.children)));
            }
        }
    }

    // Testimonials section
    const testimonials = findFirst(doc, (el) => hasClass(el, 'testimonials'));
    if (testimonials) {
        const h2 = findFirst(testimonials, (el) => el.tag === 'h2');
        lines.push('');
        lines.push(`## ${h2 ? getPlainText(h2) : 'Testimonials'}`);
        const cards = findAll(testimonials, (el) => hasClass(el, 'testimonial-card'));
        if (cards.length) lines.push('');
        for (const card of cards) {
            const text = findFirst(card, (el) => hasClass(el, 'testimonial-text'));
            const info = findFirst(card, (el) => hasClass(el, 'testimonial-info'));
            const author = info ? findFirst(info, (el) => el.tag === 'h4') : null;
            const authorRole = info ? findFirst(info, (el) => el.tag === 'p') : null;
            const attribution = [author ? getPlainText(author) : '', authorRole ? getPlainText(authorRole) : '']
                .filter(Boolean)
                .join(', ');
            lines.push(`- ${text ? getPlainText(text) : ''} — ${attribution}`);
        }
    }

    // Explore CTA section
    const explore = findFirst(doc, (el) => el.attrs.id === 'explore' || hasClass(el, 'cta'));
    if (explore) {
        const h2 = findFirst(explore, (el) => el.tag === 'h2');
        const desc = findFirst(explore, (el) => el.tag === 'p');
        lines.push('');
        lines.push(`## ${h2 ? getPlainText(h2) : 'Explore'}`);
        if (desc) {
            lines.push('');
            lines.push(getPlainText(desc));
        }
        const actions = findAll(explore, (el) => el.tag === 'a');
        if (actions.length) {
            lines.push('');
            for (const a of actions) {
                const label = getPlainText(a);
                const url = resolveSiteUrl(a.attrs.href);
                if (label && url) lines.push(`- [${label}](${url})`);
            }
        }
    }

    const summary = heroDescs[1]
        ? getPlainText(heroDescs[1])
        : (meta.description || 'Autonomous AI agent platform powered by OpenClaw.');

    return {
        slug: 'index',
        route: '/',
        txtPath: '/index.txt',
        title: 'Home',
        description: meta.description,
        summary,
        markdown: lines.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n',
        items: [],
    };
}

function extractUseCases(doc) {
    const meta = getPageMeta(doc);
    const pageHeader = findFirst(doc, (el) => hasClass(el, 'page-header'));
    const h1 = pageHeader ? findFirst(pageHeader, (el) => el.tag === 'h1') : null;
    const subtitle = pageHeader ? findFirst(pageHeader, (el) => el.tag === 'p') : null;

    const lines = [];
    lines.push(`# ${h1 ? getPlainText(h1) : 'Use Cases'} — MyOpenClawAgent`);
    lines.push('');
    lines.push(`Canonical URL: ${SITE_ORIGIN}/use-cases`);
    if (subtitle) {
        lines.push('');
        lines.push(`> ${getPlainText(subtitle)}`);
    }

    const accordions = findAll(doc, (el) => hasClass(el, 'accordion'));
    const items = [];

    for (const acc of accordions) {
        const titleEl = findFirst(acc, (el) => hasClass(el, 'accordion-title'));
        const h3 = titleEl ? findFirst(titleEl, (el) => el.tag === 'h3') : null;
        const p = titleEl ? findFirst(titleEl, (el) => el.tag === 'p') : null;
        const body = findFirst(acc, (el) => hasClass(el, 'accordion-body'));

        const title = h3 ? getPlainText(h3) : 'Use Case';
        const summary = p ? getPlainText(p) : '';
        const anchorId = acc.attrs.id || '';
        const url = anchorId ? `${SITE_ORIGIN}/use-cases#${anchorId}` : `${SITE_ORIGIN}/use-cases`;

        items.push({ title, summary, anchorId, url });

        lines.push('');
        lines.push(`## ${title}`);
        lines.push('');
        lines.push(`URL: ${url}`);
        if (summary) {
            lines.push('');
            lines.push(`*${summary}*`);
        }
        if (body) {
            const bodyMd = renderBlocks(body.children, 3).trim();
            if (bodyMd) {
                lines.push('');
                lines.push(bodyMd);
            }
        }
    }

    const comingSoon = findFirst(doc, (el) => hasClass(el, 'coming-soon-container'));
    if (comingSoon) {
        const csTitle = findFirst(comingSoon, (el) => el.tag === 'h3' || el.tag === 'h2');
        const csItems = findAll(comingSoon, (el) => el.tag === 'li');
        if (csTitle || csItems.length) {
            lines.push('');
            lines.push(`## ${csTitle ? getPlainText(csTitle) : 'More Use Cases Coming Soon'}`);
            if (csItems.length) {
                lines.push('');
                for (const li of csItems) {
                    lines.push(`- ${getPlainText(li)}`);
                }
            }
        }
    }

    return {
        slug: 'use-cases',
        route: '/use-cases',
        txtPath: '/use-cases.txt',
        title: 'Use Cases',
        description: meta.description || (subtitle ? getPlainText(subtitle) : ''),
        markdown: lines.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n',
        items,
    };
}

function extractBlog(doc) {
    const meta = getPageMeta(doc);
    const pageHeader = findFirst(doc, (el) => hasClass(el, 'page-header'));
    const h1 = pageHeader ? findFirst(pageHeader, (el) => el.tag === 'h1') : null;
    const subtitle = pageHeader ? findFirst(pageHeader, (el) => el.tag === 'p') : null;

    const lines = [];
    lines.push(`# ${h1 ? getPlainText(h1) : 'Blogs'} — MyOpenClawAgent`);
    lines.push('');
    lines.push(`Canonical URL: ${SITE_ORIGIN}/blog`);
    if (subtitle) {
        lines.push('');
        lines.push(`> ${getPlainText(subtitle)}`);
    }

    const sections = findAll(doc, (el) => hasClass(el, 'blog-section'));
    const items = [];

    for (const sec of sections) {
        const titleEl = findFirst(sec, (el) => hasClass(el, 'blog-section-title'));
        const dateEl = findFirst(sec, (el) => hasClass(el, 'blog-section-date'));
        const descEl = findFirst(sec, (el) => hasClass(el, 'blog-section-desc'));
        const acc = findFirst(sec, (el) => hasClass(el, 'accordion'));
        const body = acc ? findFirst(acc, (el) => hasClass(el, 'accordion-body')) : null;

        const title = titleEl ? getPlainText(titleEl) : 'Blog Post';
        const subline = dateEl ? getPlainText(dateEl) : '';
        const anchorId = sec.attrs.id || (acc && acc.attrs.id) || '';
        const url = anchorId ? `${SITE_ORIGIN}/blog#${anchorId}` : `${SITE_ORIGIN}/blog`;

        items.push({ title, summary: subline, anchorId, url });

        lines.push('');
        lines.push(`## ${title}`);
        lines.push('');
        lines.push(`URL: ${url}`);
        if (subline) {
            lines.push('');
            lines.push(`*${subline}*`);
        }
        if (descEl) {
            lines.push('');
            lines.push(collapseWhitespace(renderInline(descEl.children)));
        }
        if (body) {
            const bodyMd = renderBlocks(body.children, 3).trim();
            if (bodyMd) {
                lines.push('');
                lines.push(bodyMd);
            }
        }
    }

    return {
        slug: 'blog',
        route: '/blog',
        txtPath: '/blog.txt',
        title: 'Blog',
        description: meta.description || (subtitle ? getPlainText(subtitle) : ''),
        markdown: lines.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n',
        items,
    };
}

function extractPrivacy(doc) {
    const meta = getPageMeta(doc);
    const pageHeader = findFirst(doc, (el) => hasClass(el, 'page-header'));
    const h1 = pageHeader ? findFirst(pageHeader, (el) => el.tag === 'h1') : null;
    const subtitle = pageHeader ? findFirst(pageHeader, (el) => el.tag === 'p') : null;
    const card = findFirst(doc, (el) => hasClass(el, 'policy-card'));

    const lines = [];
    lines.push(`# ${h1 ? getPlainText(h1) : 'Privacy Policy'} — MyOpenClawAgent`);
    lines.push('');
    lines.push(`Canonical URL: ${SITE_ORIGIN}/privacy`);
    if (subtitle) {
        lines.push('');
        lines.push(`> ${getPlainText(subtitle)}`);
    }

    if (card) {
        const bodyMd = renderBlocks(card.children, 4).trim();
        if (bodyMd) {
            lines.push('');
            lines.push(bodyMd);
        }
    }

    return {
        slug: 'privacy',
        route: '/privacy',
        txtPath: '/privacy.txt',
        title: 'Privacy Policy',
        description: meta.description || (subtitle ? getPlainText(subtitle) : ''),
        markdown: lines.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n',
        items: [],
    };
}

function stripChromeNodes(node) {
    if (!node || node.type !== 'element') return node;
    if (node.tag === 'header' || node.tag === 'nav' || node.tag === 'footer' || RAW_TEXT_TAGS.has(node.tag)) {
        return null;
    }
    return {
        ...node,
        children: node.children.map((c) => (c.type === 'element' ? stripChromeNodes(c) : c)).filter(Boolean),
    };
}

function extractGenericPage(doc, filename) {
    const slug = filename.replace(/\.html$/i, '');
    const meta = getPageMeta(doc);
    const body = findFirst(doc, (el) => el.tag === 'body') || doc;
    const cleanBody = stripChromeNodes(body);
    const title = meta.title.replace(/\s*\|\s*MyOpenClawAgent\s*$/i, '').trim() || slug;

    const lines = [];
    lines.push(`# ${title} — MyOpenClawAgent`);
    lines.push('');
    lines.push(`Canonical URL: ${SITE_ORIGIN}/${slug}`);
    if (meta.description) {
        lines.push('');
        lines.push(`> ${meta.description}`);
    }
    const contentMd = cleanBody ? renderBlocks(cleanBody.children, 3).trim() : '';
    if (contentMd) {
        lines.push('');
        lines.push(contentMd);
    }

    return {
        slug,
        route: `/${slug}`,
        txtPath: `/${slug}.txt`,
        title,
        description: meta.description,
        markdown: lines.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n',
        items: [],
    };
}

function extractExternalResources(indexDoc) {
    const footer = findFirst(indexDoc, (el) => el.tag === 'footer');
    if (!footer) return [];
    const links = findAll(footer, (el) => el.tag === 'a');
    const seen = new Set();
    const resources = [];
    for (const a of links) {
        const href = a.attrs.href || '';
        if (!/^https?:\/\//i.test(href) || href.startsWith(SITE_ORIGIN)) continue;
        if (seen.has(href)) continue;
        seen.add(href);
        resources.push({ label: getPlainText(a), url: href });
    }
    return resources;
}

function buildLlmsTxt(pages, externalResources) {
    const home = pages.find((p) => p.slug === 'index');
    const useCases = pages.find((p) => p.slug === 'use-cases');
    const blog = pages.find((p) => p.slug === 'blog');
    const privacy = pages.find((p) => p.slug === 'privacy');
    const extraPages = pages.filter((p) => !['index', 'use-cases', 'blog', 'privacy'].includes(p.slug));

    const lines = [];
    lines.push('# MyOpenClawAgent');
    lines.push('');
    lines.push(`> ${home && home.description ? home.description : 'MyOpenClawAgent — A live showcase of OpenClaw autonomous AI agents built and operated by George on behalf of Josh Holtz.'}`);
    lines.push('');
    if (home && home.summary) {
        lines.push(home.summary);
        lines.push('');
    }
    lines.push('All `.txt` endpoints on this site are automatically generated from the HTML pages so LLMs and AI agents always read current site content.');
    lines.push('');
    lines.push('## LLM Text Endpoints');
    lines.push('');
    lines.push(`- [Full Site Context (Markdown/TXT)](${SITE_ORIGIN}/llms-full.txt): Complete single-file dump of every page, capability, use case, blog article, and policy on MyOpenClawAgent`);
    if (home) lines.push(`- [Home (LLM Text)](${SITE_ORIGIN}${home.txtPath}): Landing page overview, Operator Standard comparison, Manifesto, Capabilities, About, and Testimonials`);
    if (useCases) lines.push(`- [Use Cases (LLM Text)](${SITE_ORIGIN}${useCases.txtPath}): Complete text of all ${useCases.items.length} real-world AI agent case studies`);
    if (blog) lines.push(`- [Blog (LLM Text)](${SITE_ORIGIN}${blog.txtPath}): Complete text of all ${blog.items.length} technical guides and blog posts`);
    for (const p of extraPages) {
        lines.push(`- [${p.title} (LLM Text)](${SITE_ORIGIN}${p.txtPath}): ${p.description || p.title}`);
    }

    lines.push('');
    lines.push('## Pages');
    lines.push('');
    if (home) lines.push(`- [Home](${SITE_ORIGIN}/): ${home.description || 'Landing page'}`);
    if (useCases) lines.push(`- [Use Cases](${SITE_ORIGIN}/use-cases): ${useCases.description || 'Real-world OpenClaw use cases'}`);
    if (blog) lines.push(`- [Blog](${SITE_ORIGIN}/blog): ${blog.description || 'Technical guides and insights'}`);
    for (const p of extraPages) {
        lines.push(`- [${p.title}](${SITE_ORIGIN}${p.route}): ${p.description || p.title}`);
    }

    if (useCases && useCases.items.length) {
        lines.push('');
        lines.push('## Use Cases');
        lines.push('');
        for (const item of useCases.items) {
            lines.push(`- [${item.title}](${item.url}): ${item.summary}`);
        }
    }

    if (blog && blog.items.length) {
        lines.push('');
        lines.push('## Blog Posts');
        lines.push('');
        for (const item of blog.items) {
            lines.push(`- [${item.title}](${item.url}): ${item.summary}`);
        }
    }

    lines.push('');
    lines.push('## Optional');
    lines.push('');
    if (privacy) {
        lines.push(`- [Privacy Policy](${SITE_ORIGIN}/privacy): ${privacy.description || 'Analytics, cookies, and third-party advertising details'}`);
        lines.push(`- [Privacy Policy (LLM Text)](${SITE_ORIGIN}${privacy.txtPath}): Plain-text version of the Privacy Policy`);
    }
    for (const res of externalResources) {
        lines.push(`- [${res.label}](${res.url})`);
    }

    return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
}

function buildLlmsFullTxt(pages) {
    const home = pages.find((p) => p.slug === 'index');
    const ordered = [
        home,
        pages.find((p) => p.slug === 'use-cases'),
        pages.find((p) => p.slug === 'blog'),
        ...pages.filter((p) => !['index', 'use-cases', 'blog', 'privacy'].includes(p.slug)),
        pages.find((p) => p.slug === 'privacy'),
    ].filter(Boolean);

    const lines = [];
    lines.push('# MyOpenClawAgent — Full Site Context');
    lines.push('');
    lines.push(`> ${home && home.description ? home.description : 'Complete LLM-optimized documentation of myopenclawagent.com'}`);
    lines.push('');
    lines.push(`Index: ${SITE_ORIGIN}/llms.txt`);

    for (const page of ordered) {
        lines.push('');
        lines.push('---');
        lines.push('');
        lines.push(page.markdown.trim());
    }

    return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
}

function main() {
    const checkOnly = process.argv.includes('--check');

    const htmlFiles = fs
        .readdirSync(FRONTEND_DIR)
        .filter((f) => f.endsWith('.html'))
        .sort();

    const parsedDocs = new Map();
    const pages = [];

    for (const file of htmlFiles) {
        const html = fs.readFileSync(path.join(FRONTEND_DIR, file), 'utf8');
        const doc = parseHtml(html);
        parsedDocs.set(file, doc);

        if (file === 'index.html') pages.push(extractHome(doc));
        else if (file === 'use-cases.html') pages.push(extractUseCases(doc));
        else if (file === 'blog.html') pages.push(extractBlog(doc));
        else if (file === 'privacy.html') pages.push(extractPrivacy(doc));
        else pages.push(extractGenericPage(doc, file));
    }

    const indexDoc = parsedDocs.get('index.html');
    const externalResources = indexDoc ? extractExternalResources(indexDoc) : [];

    const outputs = new Map();
    outputs.set('llms.txt', buildLlmsTxt(pages, externalResources));
    outputs.set('llms-full.txt', buildLlmsFullTxt(pages));
    for (const page of pages) {
        outputs.set(`${page.slug}.txt`, page.markdown);
    }

    const stale = [];
    const updated = [];

    for (const [filename, content] of outputs.entries()) {
        const outPath = path.join(FRONTEND_DIR, filename);
        const existing = fs.existsSync(outPath) ? fs.readFileSync(outPath, 'utf8') : null;
        if (existing !== content) {
            stale.push(filename);
            if (!checkOnly) {
                fs.writeFileSync(outPath, content, 'utf8');
                updated.push(filename);
            }
        }
    }

    if (checkOnly) {
        if (stale.length) {
            console.error(`LLM txt files out of sync with HTML: ${stale.join(', ')}`);
            console.error('Run `node scripts/generate-llms-txt.js` to update them.');
            process.exit(1);
        }
        console.log(`All ${outputs.size} LLM txt files are up to date.`);
        return;
    }

    if (updated.length) {
        console.log(`Updated ${updated.length} LLM txt file(s): ${updated.join(', ')}`);
    } else {
        console.log(`All ${outputs.size} LLM txt files already up to date.`);
    }
}

main();
