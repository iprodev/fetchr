<script lang="ts">
    import { onDestroy } from "svelte";

    import dialogs from "$lib/state/dialogs";
    import { ncShown } from "$lib/notifycenter/runtime";
    import { checkPush, pushState } from "$lib/notifycenter/push";
    import {
        consentAnswered,
        ncApi,
        ncLoaded,
        ncStatistics,
        remember,
    } from "$lib/notifycenter/state";

    import NotifyItem from "$components/notifycenter/NotifyItem.svelte";
    import PushOffer from "$components/notifycenter/PushOffer.svelte";
    import NotifyModal from "$components/notifycenter/NotifyModal.svelte";
    import ConsentBanner from "$components/notifycenter/ConsentBanner.svelte";

    $: banners = $ncShown.filter(item => item.display === "banner");
    $: toasts = $ncShown.filter(item => item.display === "toast");

    $: topBanners = banners.filter(item => item.appearance.position === "top");
    $: bottomBanners = banners.filter(item => item.appearance.position === "bottom");
    $: topToasts = toasts.filter(item => item.appearance.position.startsWith("top"));
    $: bottomToasts = toasts.filter(item => item.appearance.position.startsWith("bottom"));

    // one dialog at a time, and not over one of fetchr's own
    $: modal = $dialogs.length ? undefined : $ncShown.find(item => item.display === "modal");

    // asked once statistics are known to be on (the inbox said so)
    $: showConsent = $ncLoaded && $ncStatistics && !$consentAnswered;

    // push is offered once, a little after fetchr opened, and not together
    // with the consent banner
    let offerPush = false;
    let offerTimer: ReturnType<typeof setTimeout> | undefined;
    let checked = false;

    $: if ($ncApi && $ncLoaded && !checked && !remember.get("push-offered")) {
        checked = true;
        checkPush().then(state => {
            if (state === "off" || state === "ios-browser") {
                offerTimer = setTimeout(() => (offerPush = true), 3000);
            }
        });
    }

    $: showOffer = offerPush
        && !showConsent
        && ($pushState === "off" || $pushState === "ios-browser" || $pushState === "denied");

    onDestroy(() => clearTimeout(offerTimer));
</script>

<div id="notify-layer">
    <div class="notify-region top">
        {#each topBanners as item (item.id)}
            <NotifyItem {item} />
        {/each}
        {#each topToasts as item (item.id)}
            <NotifyItem {item} />
        {/each}
    </div>

    <div class="notify-region bottom">
        {#each bottomToasts as item (item.id)}
            <NotifyItem {item} />
        {/each}
        {#if showOffer}
            <PushOffer onDone={() => (offerPush = false)} />
        {/if}
        {#each bottomBanners as item (item.id)}
            <NotifyItem {item} />
        {/each}
        {#if showConsent}
            <ConsentBanner />
        {/if}
    </div>
</div>

{#if modal}
    {#key modal.id}
        <NotifyModal item={modal} />
    {/key}
{/if}

<style>
    /* over the content area (the grid cell of #content), under the queue.
       both lines are given: for an absolutely positioned grid item a
       missing end line is the edge of the whole grid */
    #notify-layer {
        position: absolute;
        grid-column: 2 / 3;
        grid-row: 1 / 2;
        inset: 0;
        z-index: 8;

        display: flex;
        flex-direction: column;
        justify-content: space-between;

        overflow: hidden;
        pointer-events: none;
    }

    .notify-region {
        display: flex;
        flex-direction: column;
        gap: 8px;
        min-height: 0;
        padding: 12px 64px;
    }

    .notify-region.bottom {
        justify-content: flex-end;
    }

    .notify-region:empty {
        padding: 0;
    }

    @media screen and (max-width: 535px) {
        #notify-layer {
            grid-column: 1 / 2;
            grid-row: 1 / 2;
        }

        .notify-region.top {
            /* under the queue button */
            padding: calc(env(safe-area-inset-top) + 56px) 8px 8px;
        }

        .notify-region.bottom {
            padding: 8px;
        }
    }
</style>
