import { toID } from "@ca/schema";

/** One Pokémon from a Limitless VGC open team sheet (no stat points: sheets do not show them). */
export interface SheetMember {
  species: string;
  item?: string;
  ability: string;
  nature?: string;
  moves: string[];
}

export interface LimitlessTeam {
  /** page title, e.g. "1st Place LAIC 2026–27, São Paulo" */
  title: string;
  members: SheetMember[];
  /** "Team used by": placement, event and player for every result listed */
  usedBy: { placement: number; event: string; player: string }[];
}

const decode = (s: string) =>
  s
    .replace(/&amp;/g, "&")
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/<[^>]+>/g, "")
    .trim();

/**
 * Parse a saved Limitless VGC team page (limitlessvgc.com/teams/<id>, saved by the user once).
 * Reads only the team list markup (`div.pkmn` blocks); anything else on the page is ignored.
 */
export function parseLimitlessTeamPage(html: string): LimitlessTeam {
  const title = decode(/<title>([\s\S]*?)<\/title>/.exec(html)?.[1] ?? "").replace(
    /\s*[–-]\s*Limitless VGC\s*$/,
    "",
  );
  const blocks = html.split(/<div class="pkmn" data-id="/).slice(1);
  const members = blocks.map((b): SheetMember => {
    const id = b.slice(0, b.indexOf('"'));
    const field = (cls: string) => {
      const m = new RegExp(`<div class="${cls}">([\\s\\S]*?)</div>`).exec(b);
      return m ? decode(m[1]!) : undefined;
    };
    const ability = (field("ability") ?? "").replace(/^Ability:\s*/, "");
    const nature = field("nature")?.replace(/\s*Nature$/, "");
    const item = field("item");
    const movesHtml = /<ul class="moves">([\s\S]*?)<\/ul>/.exec(b)?.[1] ?? "";
    const moves = [...movesHtml.matchAll(/<li>([\s\S]*?)<\/li>/g)].map((m) => decode(m[1]!));
    return {
      species: toID(id),
      ...(item ? { item: toID(item) } : {}),
      ability: toID(ability),
      ...(nature ? { nature } : {}),
      moves: moves.map(toID),
    };
  });
  const results = /<div class="teamlist-results">([\s\S]*?)<\/ul>/.exec(html)?.[1] ?? "";
  const usedBy = [...results.matchAll(/<li>([\s\S]*?)<\/li>/g)].map((m) => {
    const parts = m[1]!.split(/<\/a>\s*-\s*/);
    const head = decode(m[1]!.slice(0, m[1]!.indexOf("<a")));
    return {
      placement: Number(/^(\d+)/.exec(head)?.[1] ?? 0),
      event: decode(parts[0] ?? "").replace(/^\d+\w*\s+Place\s*/, ""),
      player: decode(parts[1] ?? ""),
    };
  });
  return { title, members, usedBy };
}
