/**
 * charts.js - Chart.js Visualizations for Executive Analytics
 */

const DashboardCharts = (function() {
  let bankDoughnutChart = null;
  let publicBankDoughnutChart = null;
  let donationTrendChart = null;

  // Format currency for Chart tooltips & ticks
  function formatIDR(value) {
    if (value >= 1000000000) {
      return 'Rp ' + (value / 1000000000).toFixed(1) + ' M';
    }
    if (value >= 1000000) {
      return 'Rp ' + (value / 1000000).toFixed(1) + ' Jt';
    }
    if (value >= 1000) {
      return 'Rp ' + (value / 1000).toFixed(0) + ' Rb';
    }
    return 'Rp ' + value.toLocaleString('id-ID');
  }

  function buildBankDataset(bankData) {
    const src = bankData || {};
    const labels = ['BRI', 'Bank Jago', 'BCA', 'Mandiri', 'BNI', 'BSI', 'Midtrans', 'Lainnya'];
    const data = [
      src.BRI || 0,
      src.JAGO || 0,
      src.BCA || 0,
      src.MANDIRI || src.Mandiri || 0,
      src.BNI || 0,
      src.BSI || 0,
      src.MIDTRANS || src.Midtrans || 0,
      src.OTHER || 0
    ];

    const colors = [
      '#0A3977', // BRI Blue
      '#8A3FFC', // Bank Jago Purple
      '#00529C', // BCA Blue
      '#002D62', // Mandiri Navy
      '#E05A10', // BNI Orange
      '#00A39D', // BSI Emerald
      '#059669', // Midtrans Green
      '#94A3B8'  // Other / unknown bank
    ];

    return { labels, data, colors };
  }

  function createDoughnutOptions() {
    return {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: {
          position: 'bottom',
          labels: {
            boxWidth: 12,
            padding: 16,
            font: { family: 'Inter, system-ui, sans-serif', size: 12 }
          }
        },
        tooltip: {
          callbacks: {
            label: function(context) {
              const label = context.label || '';
              const value = context.parsed || 0;
              return ` ${label}: Rp ${value.toLocaleString('id-ID')}`;
            }
          }
        }
      },
      cutout: '70%'
    };
  }

  /**
   * Render or update the Bank Breakdown Doughnut Chart
   */
  function renderBankChart(bankData) {
    const canvas = document.getElementById('bankChartCanvas');
    if (!canvas || typeof Chart === 'undefined') return;

    const ctx = canvas.getContext('2d');
    const { labels, data, colors } = buildBankDataset(bankData);

    if (bankDoughnutChart) {
      bankDoughnutChart.data.labels = labels;
      bankDoughnutChart.data.datasets[0].data = data;
      bankDoughnutChart.update();
      return;
    }

    bankDoughnutChart = new Chart(ctx, {
      type: 'doughnut',
      data: {
        labels: labels,
        datasets: [{
          data: data,
          backgroundColor: colors,
          borderWidth: 2,
          borderColor: '#ffffff',
          hoverOffset: 6
        }]
      },
      options: createDoughnutOptions()
    });
  }

  /**
   * Render or update the Public Transparency Bank Breakdown Chart
   */
  function renderPublicBankChart(bankData) {
    const canvas = document.getElementById('publicBankChartCanvas');
    if (!canvas || typeof Chart === 'undefined') return;

    const ctx = canvas.getContext('2d');
    const { labels, data, colors } = buildBankDataset(bankData);

    if (publicBankDoughnutChart) {
      publicBankDoughnutChart.data.labels = labels;
      publicBankDoughnutChart.data.datasets[0].data = data;
      publicBankDoughnutChart.update();
      return;
    }

    publicBankDoughnutChart = new Chart(ctx, {
      type: 'doughnut',
      data: {
        labels: labels,
        datasets: [{
          data: data,
          backgroundColor: colors,
          borderWidth: 2,
          borderColor: '#ffffff',
          hoverOffset: 6
        }]
      },
      options: createDoughnutOptions()
    });
  }

  /**
   * Render or update the Donation Trend Chart (Daily / Influx)
   */
  function renderTrendChart(dailyTotals) {
    const canvas = document.getElementById('trendChartCanvas');
    if (!canvas) return;

    const ctx = canvas.getContext('2d');

    // Sort dates
    const dates = Object.keys(dailyTotals || {}).sort();
    // Default last 7 dates if empty
    const displayDates = dates.length > 0 ? dates.slice(-14) : ['2026-11-05', '2026-11-06', '2026-11-07', '2026-11-08', '2026-11-09', '2026-11-10'];
    const values = displayDates.map(d => dailyTotals[d] || 0);

    // Friendly date labels: "05 Nov", "06 Nov"
    const formattedLabels = displayDates.map(d => {
      try {
        const parts = d.split('-');
        if (parts.length === 3) {
          const months = ['Jan','Feb','Mar','Apr','Mei','Jun','Jul','Agu','Sep','Okt','Nov','Des'];
          const m = parseInt(parts[1], 10) - 1;
          return `${parts[2]} ${months[m] || ''}`;
        }
      } catch (e) {}
      return d;
    });

    if (donationTrendChart) {
      donationTrendChart.data.labels = formattedLabels;
      donationTrendChart.data.datasets[0].data = values;
      donationTrendChart.update();
      return;
    }

    // Gradient fill
    const gradient = ctx.createLinearGradient(0, 0, 0, 280);
    gradient.addColorStop(0, 'rgba(0, 82, 156, 0.35)');
    gradient.addColorStop(1, 'rgba(0, 82, 156, 0.00)');

    donationTrendChart = new Chart(ctx, {
      type: 'line',
      data: {
        labels: formattedLabels,
        datasets: [{
          label: 'Donasi Masuk (Rp)',
          data: values,
          borderColor: '#00529C',
          backgroundColor: gradient,
          borderWidth: 2.5,
          tension: 0.35,
          fill: true,
          pointBackgroundColor: '#00529C',
          pointBorderColor: '#ffffff',
          pointBorderWidth: 2,
          pointRadius: 4,
          pointHoverRadius: 6
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: {
          mode: 'index',
          intersect: false
        },
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              label: function(context) {
                return ` Inflow: Rp ${context.parsed.y.toLocaleString('id-ID')}`;
              }
            }
          }
        },
        scales: {
          x: {
            grid: { display: false },
            ticks: {
              font: { family: 'Inter, system-ui, sans-serif', size: 11 },
              color: '#64748B'
            }
          },
          y: {
            border: { dash: [4, 4] },
            grid: { color: '#F1F5F9' },
            ticks: {
              font: { family: 'Inter, system-ui, sans-serif', size: 11 },
              color: '#64748B',
              callback: function(val) {
                return formatIDR(val);
              }
            }
          }
        }
      }
    });
  }

  function clearPublic() {
    if (publicBankDoughnutChart) {
      publicBankDoughnutChart.destroy();
      publicBankDoughnutChart = null;
    }
  }

  function clear() {
    if (bankDoughnutChart) {
      bankDoughnutChart.destroy();
      bankDoughnutChart = null;
    }
    if (donationTrendChart) {
      donationTrendChart.destroy();
      donationTrendChart = null;
    }
  }

  return {
    renderBankChart,
    renderPublicBankChart,
    renderTrendChart,
    clearPublic,
    clear
  };
})();

