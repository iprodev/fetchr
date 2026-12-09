import IconInfoCircle from "@tabler/icons-svelte/IconInfoCircle.svelte";
import IconCircleCheck from "@tabler/icons-svelte/IconCircleCheck.svelte";
import IconAlertOctagon from "@tabler/icons-svelte/IconAlertOctagon.svelte";
import IconAlertTriangle from "@tabler/icons-svelte/IconAlertTriangle.svelte";

import type { Level } from "$lib/notifycenter/item";

export const levelIcons: Record<Level, ConstructorOfATypedSvelteComponent> = {
    info: IconInfoCircle,
    success: IconCircleCheck,
    warning: IconAlertTriangle,
    error: IconAlertOctagon,
};

// a warning or an error is read out right away
export const isUrgent = (level: Level) => level === "warning" || level === "error";
