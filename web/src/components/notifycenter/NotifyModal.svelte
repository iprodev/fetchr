<script lang="ts">
    import { onDestroy, onMount, tick } from "svelte";

    import { t } from "$lib/i18n/translations";
    import { dismissItem, openItem, runAction } from "$lib/notifycenter/runtime";
    import type { NcItem } from "$lib/notifycenter/item";

    import { isUrgent, levelIcons } from "$components/notifycenter/levels";
    import NotifyText from "$components/notifycenter/NotifyText.svelte";
    import NotifyImage from "$components/notifycenter/NotifyImage.svelte";

    export let item: NcItem;

    let dialog: HTMLDialogElement;
    let open = false;

    $: icon = levelIcons[item.level];

    type Button = { label: string, main: boolean, run: () => unknown };

    // its own buttons first; without any, "open" for its link. "close" when
    // it may be closed
    $: buttons = [
        ...item.actions.map((action, i): Button => ({
            label: action.label,
            main: i === 0,
            run: () => runAction(item, i),
        })),
        ...(!item.actions.length && item.url ? [{
            label: $t("notification.nc.open"),
            main: true,
            run: () => openItem(item),
        }] : []),
        ...(item.dismissible ? [{
            label: $t("notification.nc.close"),
            main: false,
            run: () => dismissItem(item),
        }] : []),
    ] as Button[];

    const close = () => {
        if (item.dismissible) dismissItem(item);
    };

    // escape: closes it when it may be closed, and never closes the dialog
    // element by itself (it's closed when the notification is gone)
    const cancel = (e: Event) => {
        e.preventDefault();
        close();
    };

    const titleClick = (e: MouseEvent) => {
        if (e.ctrlKey || e.metaKey || e.shiftKey || e.button !== 0) return;
        e.preventDefault();
        openItem(item);
    };

    onMount(() => {
        dialog.showModal();
        tick().then(() => (open = true));
    });

    onDestroy(() => {
        if (dialog?.open) dialog.close();
    });
</script>

<dialog
    id="notify-{item.id}"
    class="notify-modal position-{item.appearance.position}"
    class:open
    aria-labelledby="notify-{item.id}-title"
    bind:this={dialog}
    on:cancel={cancel}
>
    <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
    <div class="notify-backdrop" aria-hidden="true" on:click={close}></div>

    <div
        class="dialog-body notify-dialog size-{item.appearance.size} tone-{item.level}"
        role={isUrgent(item.level) ? "alertdialog" : "document"}
        dir={item.dir}
        lang={item.lang || undefined}
    >
        {#if item.image}
            <div class="notify-picture">
                <NotifyImage src={item.image} />
            </div>
        {/if}

        <div class="notify-inner">
            <div class="notify-header">
                <div class="notify-icon" aria-hidden="true">
                    <svelte:component this={icon} />
                </div>
                <h2 class="notify-title" id="notify-{item.id}-title" tabindex="-1">
                    {#if item.url}
                        <a href={item.url} rel="noopener noreferrer" on:click={titleClick}>{item.title}</a>
                    {:else}
                        {item.title}
                    {/if}
                </h2>
            </div>
            <NotifyText {item} />
        </div>

        {#if buttons.length}
            <div class="notify-buttons">
                {#each buttons as button}
                    <button
                        class="button elevated notify-button"
                        class:active={button.main}
                        on:click={() => button.run()}
                    >
                        {button.label}
                    </button>
                {/each}
            </div>
        {/if}
    </div>
</dialog>

<style>
    .notify-modal {
        z-index: 100;
    }

    .notify-modal.position-top {
        justify-content: flex-start;
        padding-top: calc(env(safe-area-inset-top) + 48px);
        box-sizing: border-box;
    }

    .notify-modal.position-bottom {
        justify-content: flex-end;
        padding-bottom: calc(env(safe-area-inset-bottom) + 48px);
        box-sizing: border-box;
    }

    .notify-backdrop {
        position: absolute;
        inset: 0;
        z-index: -1;
        background-color: var(--dialog-backdrop);
        backdrop-filter: blur(7px);
        -webkit-backdrop-filter: blur(7px);
        animation: notify-fade 0.2s;
    }

    :global([data-reduce-transparency="true"]) .notify-backdrop {
        backdrop-filter: none;
        -webkit-backdrop-filter: none;
    }

    .notify-dialog {
        --notify-accent: var(--blue);

        gap: var(--padding);
        max-width: 400px;
        width: calc(100% - var(--padding) - var(--dialog-padding) * 2);
        max-height: 85%;
        margin: calc(var(--padding) / 2);
        align-items: stretch;
    }

    .notify-dialog.size-small {
        max-width: 320px;
    }

    .notify-dialog.size-large {
        max-width: 560px;
    }

    .tone-success { --notify-accent: var(--green); }
    .tone-warning { --notify-accent: var(--orange); }
    .tone-error { --notify-accent: var(--red); }

    .notify-picture {
        --notify-image-height: 220px;
    }

    .notify-inner {
        display: flex;
        flex-direction: column;
        gap: 8px;
        overflow-y: auto;
        text-align: start;
    }

    .notify-header {
        display: flex;
        flex-direction: row;
        align-items: center;
        gap: 10px;
    }

    .notify-icon {
        display: flex;
        flex-shrink: 0;
        color: var(--notify-accent);
    }

    .notify-icon :global(svg) {
        width: 30px;
        height: 30px;
        stroke-width: 1.6px;
    }

    .notify-title {
        color: var(--secondary);
        font-size: 19px;
        letter-spacing: -0.5px;
        overflow-wrap: anywhere;
    }

    .notify-title a {
        color: inherit;
        text-decoration: none;
    }

    .notify-title a:hover {
        text-decoration: underline;
    }

    .notify-inner :global(.notify-body) {
        font-size: 14.5px;
        line-height: 1.6;
    }

    .notify-buttons {
        display: flex;
        flex-direction: row;
        flex-wrap: wrap;
        gap: calc(var(--padding) / 2);
    }

    .notify-button {
        flex: 1;
        min-width: fit-content;
        height: 40px;
    }

    @keyframes notify-fade {
        from {
            opacity: 0;
        }
    }
</style>
