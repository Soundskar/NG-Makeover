/** The studio's initials on plum: the same mark as the app's icon on the phone. */
export function BrandMark({ size = 84, className }: { size?: number; className?: string }) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 100 100" role="img" aria-label="Namita Garg Makeover">
      <rect width="100" height="100" rx="24" fill="var(--mark)" />
      <text x="50" y="65" textAnchor="middle" fill="var(--on-mark)" fontFamily="'Inter Tight Variable', Arial, sans-serif"
        fontWeight="800" fontSize="44" letterSpacing="-1">NG</text>
    </svg>
  );
}
