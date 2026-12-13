// Test-controlled stand-in for Vesktop's screen share picker.
export function openScreenSharePicker(sources: any[], skip: boolean) {
    const w = window as any;
    // what camera state looked like at the moment the picker opened
    w.__pickerCalls.push({ sources, skip, liveCams: w.liveCams() });
    return w.__pickerImpl(sources);
}
