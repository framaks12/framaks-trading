(() => {
  const ids = [
    'risk-balance',
    'risk-percent',
    'risk-stake',
    'risk-payout'
  ];

  const fields = Object.fromEntries(
    ids.map(id => [id, document.getElementById(id)])
  );

  const output = {
    budget: document.getElementById('risk-budget'),
    exposure: document.getElementById('risk-exposure'),
    loss: document.getElementById('risk-loss'),
    profit: document.getElementById('risk-profit'),
    assessment: document.getElementById('risk-assessment')
  };

  if (ids.some(id => !fields[id]) ||
      Object.values(output).some(el => !el)) return;

  const money = value =>
    '$' + value.toLocaleString('en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    });

  function calculate() {
    const balance = Number(fields['risk-balance'].value);
    const percent = Number(fields['risk-percent'].value);
    const stake = Number(fields['risk-stake'].value);
    const payout = Number(fields['risk-payout'].value);

    const valid =
      [balance, percent, stake, payout].every(Number.isFinite) &&
      balance > 0 &&
      percent > 0 && percent <= 100 &&
      stake >= 0 &&
      payout >= 0;

    if (!valid) {
      output.assessment.textContent =
        'Enter a positive balance, a risk percentage above 0 and up to 100, and non-negative stake and profit values.';
      return;
    }

    const budget = balance * percent / 100;
    const exposure = stake / balance * 100;

    output.budget.textContent = money(budget);
    output.exposure.textContent = exposure.toFixed(2) + '%';
    output.loss.textContent = money(stake);
    output.profit.textContent = money(payout);

    if (stake === 0) {
      output.assessment.textContent = 'Enter a proposed stake to assess exposure.';
    } else if (stake > budget) {
      output.assessment.textContent =
        'Above risk budget: the proposed stake exceeds your selected risk allowance.';
    } else {
      output.assessment.textContent =
        'Within selected risk budget. This does not mean the contract is safe or profitable.';
    }
  }

  ids.forEach(id => fields[id].addEventListener('input', calculate));
  calculate();
})();
