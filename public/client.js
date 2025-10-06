// public/client.js
const socket = io();

const stateDisplay = document.getElementById('game-state');
const timerBar = document.getElementById('timer-bar');
const timeLeftSpan = document.getElementById('time-left');
const messageElement = document.getElementById('message');
const playersList = document.getElementById('players-list');
const questionDisplay = document.getElementById('current-question');
const categoryDisplay = document.getElementById('question-category');

const joinForm = document.getElementById('join-form');
const gameArea = document.getElementById('game-area');

const writingPhase = document.getElementById('writing-phase');
const votingPhase = document.getElementById('voting-phase');
const scoringPhase = document.getElementById('scoring-phase');
const answersContainer = document.getElementById('answers-container');
const answerInput = document.getElementById('answer-input');

let playerName = '';
let totalTime = 0; // لضبط عرض الشريط الزمني

function joinGame() {
    playerName = document.getElementById('player-name-input').value.trim();
    if (playerName) {
        socket.emit('join_game', playerName);
        joinForm.style.display = 'none';
        gameArea.style.display = 'block';
    } else {
        alert('الرجاء إدخال اسمك.');
    }
}

function submitAnswer() {
    const answer = answerInput.value.trim();
    if (answer) {
        socket.emit('submit_answer', answer);
        answerInput.value = '';
        writingPhase.style.display = 'none';
        stateDisplay.textContent = 'تم إرسال إجابتك. ننتظر باقي اللاعبين...';
    }
}

function submitVote(answerId) {
    // إيقاف النبض بعد التصويت
    timerBar.classList.remove('pulsing'); 
    socket.emit('submit_vote', answerId);
    votingPhase.style.display = 'none';
    stateDisplay.textContent = 'تم التصويت. ننتظر النتائج...';
}

socket.on('message', (msg) => {
    messageElement.textContent = msg;
    setTimeout(() => messageElement.textContent = '', 5000);
});

// تحديث حالة اللاعبين ولوحة النتائج
socket.on('room_status', (status) => {
    // تحديث قائمة اللاعبين
    playersList.innerHTML = status.players.map(p => `
        <div class="player-score">
            <span class="player-name ${p.delete_option ? 'has-delete-option' : ''}">
                ${p.name}
                ${p.delete_option ? ' (ميزة الحذف)' : ''}
            </span>
            <span>${p.score} نقطة </span>
            <span class="player-status">${p.status}</span>
        </div>
    `).join('');

    // تحديث الحالة
    switch (status.state) {
        case 'WAITING':
            stateDisplay.textContent = `ننتظر المزيد من اللاعبين... (${status.players.length}/${status.roundNumber === 0 ? '5' : '5'})`;
            writingPhase.style.display = 'none';
            votingPhase.style.display = 'none';
            scoringPhase.style.display = 'none';
            break;
        case 'WRITING':
            stateDisplay.textContent = `جولة رقم ${status.roundNumber} - مرحلة الكتابة (30 ثانية)`;
            break;
        case 'VOTING':
            stateDisplay.textContent = `جولة رقم ${status.roundNumber} - مرحلة التصويت (15 ثانية)`;
            break;
        case 'SCORING':
            stateDisplay.textContent = `جولة رقم ${status.roundNumber} - عرض النتائج`;
            break;
    }
});

// بدء مرحلة الكتابة
socket.on('game_start', (data) => {
    totalTime = data.writingTime;
    questionDisplay.textContent = data.question;
    categoryDisplay.textContent = `الفئة: ${data.category}`;
    writingPhase.style.display = 'block';
    votingPhase.style.display = 'none';
    scoringPhase.style.display = 'none';
});

// بدء مرحلة التصويت
socket.on('start_voting', (data) => {
    totalTime = data.votingTime;
    writingPhase.style.display = 'none';
    votingPhase.style.display = 'block';
    
    answersContainer.innerHTML = '';
    
    // عرض خيارات التصويت
    data.answers.forEach(answer => {
        // إنشاء زر لكل إجابة
        const button = document.createElement('div');
        button.className = 'answer-option';
        button.textContent = answer.text;
        button.onclick = () => submitVote(answer.id);
        answersContainer.appendChild(button);
    });
});

// تحديث المؤقت
socket.on('timer_tick', (seconds) => {
    timeLeftSpan.textContent = seconds;
    const percentage = (seconds / totalTime) * 100;
    timerBar.style.width = `${percentage}%`;

    // تغيير لون الشريط وتطبيق النبض
    if (seconds <= 5) {
        timerBar.style.backgroundColor = 'red';
        timerBar.classList.add('pulsing');
    } else if (seconds > 5 && seconds <= totalTime / 2) {
        timerBar.style.backgroundColor = 'orange';
        timerBar.classList.remove('pulsing');
    } else {
        timerBar.style.backgroundColor = '#4CAF50';
        timerBar.classList.remove('pulsing');
    }
});

// عرض نتائج الجولة
socket.on('round_results', (data) => {
    writingPhase.style.display = 'none';
    votingPhase.style.display = 'none';
    scoringPhase.style.display = 'block';
    
    timerBar.classList.remove('pulsing'); // إيقاف النبض
    timerBar.style.width = '0%'; // إيقاف الشريط

    document.getElementById('correct-answer-display').innerHTML = `
        الإجابة الصحيحة هي: <strong style="color: green;">${data.correctAnswer}</strong>
    `;

    const resultsDetails = document.getElementById('results-details');
    resultsDetails.innerHTML = '<h4>توزيع النقاط:</h4>';

    // عرض تفاصيل التصويت والنقاط المكتسبة
    data.allPlayers.forEach(player => {
        const update = data.scoresUpdate[player.name] || { pointsGained: 0 };
        const resultItem = document.createElement('p');
        resultItem.innerHTML = `
            <strong>${player.name}</strong>: 
            اكتسب ${update.pointsGained} نقطة. 
            | إجمالي النقاط: ${player.score}
        `;
        resultsDetails.appendChild(resultItem);
    });
});

// إشعار اللاعبين بتقديم إجابة أو تصويت
socket.on('player_submitted', (name) => {
    if (playerName !== name) {
        messageElement.textContent = `${name} قدم إجابته.`;
    }
});

socket.on('player_voted', (name) => {
    if (playerName !== name) {
        messageElement.textContent = `${name} صوّت.`;
    }
});