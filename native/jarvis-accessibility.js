import { registerPlugin } from '@capacitor/core';

const JarvisAccessibility = registerPlugin('JarvisAccessibility');

window.jarvisScanAccessibleScreen = async function () {
    const result = await JarvisAccessibility.scanScreen();
    return String(result?.screenText || '').trim();
};
