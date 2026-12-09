<script lang="ts">
    // fetchr is cross-origin isolated, so an image from another site loads
    // only with cors or a cross-origin-resource-policy header. it's tried
    // with cors first, then without, and left out if neither works.
    export let src: string;

    let attempt = 0;
    let loaded = false;
    let current = src;

    // another image: start over
    $: if (src !== current) {
        current = src;
        attempt = 0;
        loaded = false;
    }
</script>

{#if attempt < 2}
    {#key attempt}
        <img
            class="notify-image"
            class:loaded
            {src}
            alt=""
            loading="lazy"
            decoding="async"
            referrerpolicy="no-referrer"
            crossorigin={attempt === 0 ? "anonymous" : undefined}
            on:load={() => (loaded = true)}
            on:error={() => attempt++}
        />
    {/key}
{/if}

<style>
    .notify-image {
        display: block;
        width: 100%;
        max-height: var(--notify-image-height, 160px);
        object-fit: cover;
        border-radius: calc(var(--border-radius) - 2px);
        background-color: var(--button-elevated);
        opacity: 0;
        transition: opacity 0.2s;
    }

    .notify-image.loaded {
        opacity: 1;
    }
</style>
