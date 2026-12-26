import type { WebPreferences } from "electron";

/**
 * Web preferences of the windows that show Penpot.
 *
 * The AI draws and exports through the open page. Chromium stops the frames and slows the timers of
 * a minimized or covered window, so a call that takes a second would take minutes while the user
 * works in another program: throttling is off.
 *
 * @param preload - preload script, or undefined for none
 */
export function appWindowPreferences(preload?: string): WebPreferences {
    return {
        ...(preload === undefined ? {} : { preload }),
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        backgroundThrottling: false,
    };
}
