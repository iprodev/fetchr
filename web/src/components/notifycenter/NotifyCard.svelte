<script lang="ts" context="module">
    export type CardAction = {
        label: string;
        main?: boolean;
        disabled?: boolean;
        run: () => unknown;
    };
</script>

<script lang="ts">
    import { t } from "$lib/i18n/translations";

    import NotifyImage from "$components/notifycenter/NotifyImage.svelte";

    import IconX from "@tabler/icons-svelte/IconX.svelte";

    export let id: string;

    // a toast is a small card in a corner, a banner a wide strip
    export let kind: "toast" | "banner" = "toast";
    export let size: "small" | "medium" | "large" = "medium";
    export let align: "start" | "center" | "end" = "center";
    export let side: "top" | "bottom" = "top";

    export let tone: "info" | "success" | "warning" | "error" | "neutral" = "neutral";
    export let icon: ConstructorOfATypedSvelteComponent | null = null;

    export let title: string;
    export let dir: "ltr" | "rtl" | undefined = undefined;
    export let lang: string | undefined = undefined;
    export let image: string | null = null;

    // the notification has a link: the title and the card open it
    export let href: string | null = null;
    export let onOpen: (() => unknown) | null = null;

    export let actions: CardAction[] = [];

    export let closable = false;
    export let onClose: () => unknown = () => {};

    export let urgent = false;

    const interactive = "a, button, input, select, textarea, [role='button']";

    const cardClick = (e: MouseEvent) => {
        if (!onOpen) return;
        if ((e.target as Element | null)?.closest?.(interactive)) return;
        if (window.getSelection()?.toString()) return;
        onOpen();
    };

    const titleClick = (e: MouseEvent) => {
        // new tab and the like are left to the browser
        if (e.ctrlKey || e.metaKey || e.shiftKey || e.button !== 0) return;
        e.preventDefault();
        onOpen?.();
    };
</script>

<!-- the title is the keyboard way to open it, the card is a bigger target -->
<!-- svelte-ignore a11y_click_events_have_key_events a11y_no_noninteractive_element_interactions a11y_no_static_element_interactions -->
<div
    id="notify-{id}"
    class="notify-card {kind} size-{size} align-{align} side-{side} tone-{tone}"
    class:clickable={!!onOpen}
    class:has-image={!!image}
    role={urgent ? "alert" : "status"}
    aria-labelledby="notify-{id}-title"
    {dir}
    {lang}
    on:click={cardClick}
>
    {#if image && kind === "toast"}
        <div class="notify-picture">
            <NotifyImage src={image} />
        </div>
    {/if}

    <div class="notify-main">
        {#if image && kind === "banner"}
            <div class="notify-thumb">
                <NotifyImage src={image} />
            </div>
        {:else if icon}
            <div class="notify-icon" aria-hidden="true">
                <svelte:component this={icon} />
            </div>
        {/if}

        <div class="notify-text">
            <h4 class="notify-title" id="notify-{id}-title">
                {#if href}
                    <a {href} rel="noopener noreferrer" on:click={titleClick}>{title}</a>
                {:else}
                    {title}
                {/if}
            </h4>
            <slot></slot>
        </div>

        {#if closable}
            <button
                class="notify-close"
                aria-label={$t("notification.nc.close")}
                title={$t("notification.nc.close")}
                on:click={() => onClose()}
            >
                <IconX />
            </button>
        {/if}
    </div>

    {#if actions.length}
        <div class="notify-actions">
            {#each actions as action}
                <button
                    class="button elevated notify-action"
                    class:active={action.main}
                    disabled={action.disabled}
                    on:click={() => action.run()}
                >
                    {action.label}
                </button>
            {/each}
        </div>
    {/if}
</div>

<style>
    .notify-card {
        --notify-accent: var(--gray);

        display: flex;
        flex-direction: column;
        gap: 10px;
        padding: 12px;
        width: 100%;
        box-sizing: border-box;
        pointer-events: all;

        background-color: var(--popup-bg);
        color: var(--secondary);
        border-radius: 18px;
        box-shadow:
            0 0 0 1.5px var(--popup-stroke) inset,
            0 0 20px 0 var(--popover-glow);

        animation: notify-in-top 0.35s cubic-bezier(0.53, 0.05, 0.23, 1.15);
    }

    .notify-card.side-bottom {
        animation-name: notify-in-bottom;
    }

    :global([data-reduce-motion="true"]) .notify-card {
        animation: none;
    }

    .notify-card.clickable {
        cursor: pointer;
    }

    .tone-info { --notify-accent: var(--blue); }
    .tone-success { --notify-accent: var(--green); }
    .tone-warning { --notify-accent: var(--orange); }
    .tone-error { --notify-accent: var(--red); }

    /* toasts in a corner */
    .toast {
        max-width: 340px;
    }

    .toast.size-small {
        max-width: 280px;
    }

    .toast.size-large {
        max-width: 420px;
    }

    .align-start {
        align-self: flex-start;
    }

    .align-center {
        align-self: center;
    }

    .align-end {
        align-self: flex-end;
    }

    /* banners across the page */
    .banner {
        align-self: center;
        max-width: 720px;
        border-inline-start: 4px solid var(--notify-accent);
    }

    .banner.size-small {
        max-width: 520px;
    }

    .banner.size-large {
        max-width: none;
    }

    .notify-main {
        display: flex;
        flex-direction: row;
        align-items: flex-start;
        gap: 10px;
    }

    .notify-icon {
        display: flex;
        flex-shrink: 0;
        align-items: center;
        justify-content: center;
        padding: 4px;
        border-radius: 8px;
        color: var(--notify-accent);
        background-color: var(--button-elevated);
    }

    .notify-icon :global(svg) {
        width: 22px;
        height: 22px;
        stroke-width: 1.8px;
    }

    .notify-thumb {
        --notify-image-height: 48px;
        flex-shrink: 0;
        width: 48px;
        height: 48px;
    }

    .notify-thumb :global(img) {
        height: 48px;
    }

    .notify-picture {
        --notify-image-height: 150px;
    }

    .notify-text {
        display: flex;
        flex-direction: column;
        gap: 3px;
        flex: 1;
        min-width: 0;
        padding-top: 3px;
        overflow-wrap: anywhere;
    }

    .notify-title {
        font-size: 14.5px;
        line-height: 1.35;
        letter-spacing: 0;
    }

    .size-large .notify-title {
        font-size: 16px;
    }

    .size-small .notify-title {
        font-size: 13.5px;
    }

    .notify-title a {
        color: inherit;
        text-decoration: none;
    }

    .notify-title a:hover {
        text-decoration: underline;
    }

    .notify-close {
        flex-shrink: 0;
        padding: 4px;
        border-radius: 8px;
        background: none;
        box-shadow: none;
        color: var(--gray);
    }

    @media (hover: hover) {
        .notify-close:hover {
            background-color: var(--button-hover-transparent);
            color: var(--secondary);
        }
    }

    .notify-close :global(svg) {
        width: 18px;
        height: 18px;
        stroke-width: 2px;
    }

    .notify-actions {
        display: flex;
        flex-direction: row;
        flex-wrap: wrap;
        gap: 6px;
    }

    .notify-action {
        flex: 1;
        min-width: fit-content;
        padding: 7px 12px;
        font-size: 13.5px;
        border-radius: 10px;
    }

    .notify-action[disabled] {
        opacity: 0.6;
    }

    @media screen and (max-width: 535px) {
        .toast,
        .banner {
            max-width: none;
            align-self: stretch;
        }
    }

    @keyframes notify-in-top {
        from {
            opacity: 0;
            transform: translateY(-12px) scale(0.97);
        }
    }

    @keyframes notify-in-bottom {
        from {
            opacity: 0;
            transform: translateY(12px) scale(0.97);
        }
    }
</style>
