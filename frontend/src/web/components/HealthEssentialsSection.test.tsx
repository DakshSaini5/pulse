import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { HealthEssentialsSection, HEALTH_ESSENTIALS } from './HealthEssentialsSection';

describe('HealthEssentialsSection', () => {
  it('renders Health essentials heading and all 5 editorial cards without emojis', () => {
    const { container } = render(<HealthEssentialsSection />);
    expect(screen.getByRole('heading', { name: 'Health essentials' })).toBeTruthy();
    expect(screen.queryByText(/daily health tips/i)).toBeNull();

    for (const item of HEALTH_ESSENTIALS) {
      expect(screen.getByText(item.title)).toBeTruthy();
      expect(screen.getByText(item.description)).toBeTruthy();
    }

    // Ensure no emojis were introduced
    expect(/[\u{1F300}-\u{1FAFF}]/u.test(container.textContent || '')).toBe(false);
  });

  it('provides 5 accessible pagination controls and updates active state', () => {
    render(<HealthEssentialsSection />);
    const region = screen.getByRole('region', { name: 'Health essentials cards' });
    (region as any).scrollTo = vi.fn();

    const firstDot = screen.getByRole('button', { name: 'View Stay hydrated' });
    const thirdDot = screen.getByRole('button', { name: 'View Sleep well' });
    expect(firstDot.getAttribute('aria-current')).toBe('true');
    expect(thirdDot.getAttribute('aria-current')).toBeNull();

    fireEvent.click(thirdDot);
    expect(thirdDot.getAttribute('aria-current')).toBe('true');
    expect(firstDot.getAttribute('aria-current')).toBeNull();
  });
});
