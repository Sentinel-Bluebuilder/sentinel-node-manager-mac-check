interface Props {
  name: string;
  label: string;
  onOpen: () => void;
}

export function NodeReportLink({ name, label, onOpen }: Props) {
  return (
    <button type="button" className="node-report-link" aria-label={label} title={label}
      onClick={event => { event.stopPropagation(); onOpen(); }}>
      <span className="tbl-line er-name">{name}</span>
      <svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
        <path d="M3 8h10m-4-4 4 4-4 4" />
      </svg>
    </button>
  );
}
