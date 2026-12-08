import type { Condition } from './types';

export class IsMobileDevice implements Condition {
  evaluate(): boolean {
    if (typeof navigator === 'undefined') return false;
    const ua = (navigator.userAgent || '').toLowerCase();
    const windows = ua.includes('windows');
    return (
      (!windows && ua.includes('android') && ua.includes('mobile')) ||
      (!windows && ua.includes('iphone')) ||
      ua.includes('ipod') ||
      (windows && ua.includes('phone')) ||
      ((ua.includes('blackberry') || ua.includes('bb10')) && !ua.includes('tablet')) ||
      ((ua.includes('(mobile') || ua.includes('(tablet')) &&
        ua.includes(' rv:') &&
        ua.includes('mobile')) ||
      ua.includes('meego')
    );
  }
}
