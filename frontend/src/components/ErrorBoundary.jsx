import React from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';

export default class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error) {
    return {
      hasError: true,
      message: error?.message || 'An unexpected rendering error occurred.',
    };
  }

  componentDidCatch(error, info) {
    console.error('SafeVision ErrorBoundary caught:', error, info?.componentStack);
  }

  handleReset = () => {
    this.setState({ hasError: false, message: '' });
    if (this.props.onReset) {
      this.props.onReset();
    }
  };

  render() {
    if (this.state.hasError) {
      if (this.props.fallback) {
        return this.props.fallback;
      }
      return (
        <div className="page-wrapper">
          <div className="glass-panel" style={{ padding: '2rem', borderRadius: '20px', maxWidth: '600px', margin: '2rem auto', textAlign: 'center', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '1rem' }}>
            <div style={{ width: '56px', height: '56px', borderRadius: '14px', background: 'rgba(244, 63, 94, 0.15)', color: 'var(--rose-primary)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <AlertTriangle size={28} />
            </div>
            <h2 style={{ fontSize: '1.3rem', fontWeight: 800 }}>View Recovery Mode</h2>
            <p style={{ color: 'var(--text-dark-secondary)', fontSize: '0.9rem', lineHeight: 1.5 }}>
              {this.state.message}
            </p>
            <button onClick={this.handleReset} className="btn-primary">
              <RefreshCw size={16} /> Reload Section
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
