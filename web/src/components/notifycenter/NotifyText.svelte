<script lang="ts">
    import { report } from "$lib/notifycenter/runtime";
    import type { NcItem } from "$lib/notifycenter/item";

    export let item: NcItem;

    // a link in the text was opened (it opens in a new tab by itself)
    const textClick = (e: MouseEvent) => {
        if ((e.target as Element | null)?.closest?.("a[href]")) {
            report(item, "click");
        }
    };
</script>

{#if item.html}
    <!-- the html is cleaned in item.ts: a few tags, only http(s) links -->
    <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
    <div class="notify-body notify-html" on:click={textClick}>
        {@html item.html}
    </div>
{:else if item.text}
    <div class="notify-body notify-plain">{item.text}</div>
{/if}

<style>
    .notify-body {
        font-size: 13px;
        font-weight: 500;
        line-height: 1.5;
        color: var(--gray);
        user-select: text;
        -webkit-user-select: text;
        overflow-wrap: anywhere;
    }

    .notify-plain {
        white-space: pre-line;
    }

    .notify-html :global(p) {
        margin: 0 0 6px;
    }

    .notify-html :global(p:last-child) {
        margin-bottom: 0;
    }

    .notify-html :global(a) {
        color: var(--blue);
        text-decoration: underline;
        text-underline-offset: 2px;
    }

    .notify-html :global(strong) {
        color: var(--secondary);
        font-weight: 500;
    }

    .notify-html :global(code) {
        font-family: "Noto Sans Mono", "IBM Plex Mono", monospace;
        font-size: 12px;
        padding: 1px 4px;
        border-radius: 4px;
        background-color: var(--button-elevated);
    }

    .notify-html :global(ul),
    .notify-html :global(ol) {
        margin: 4px 0;
        padding-inline-start: 18px;
    }
</style>
