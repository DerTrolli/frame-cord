// Test-controlled stand-in for Vesktop's screen share picker.
export function openScreenSharePicker(sources: any[], skip: boolean) {
    const w = window as any;
    w.__pickerCalls.push({ sources, skip });
    return w.__pickerImpl(sources);
}
