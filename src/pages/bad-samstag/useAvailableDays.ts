import { useEffect, useState } from 'react';
import { availableDays } from './dates';

export function useAvailableDays() {
  // Prerender und erster Browser-Render müssen identisch bleiben.
  const [days, setDays] = useState<string[] | null>(null);
  useEffect(() => {
    const update = () => setDays(availableDays(new Date()));
    update();
    const interval = window.setInterval(update, 60_000);
    window.addEventListener('focus', update);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener('focus', update);
    };
  }, []);
  return days;
}

