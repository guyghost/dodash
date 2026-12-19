% P0.5 : sources fixes de PROLOG_SOURCE, jamais de but construit depuis stdin.
:- use_module(library(http/json)).
:- include('../../indicators-prolog/prolog/math.pl').
:- include('../../indicators-prolog/prolog/series.pl').
:- include('../../indicators-prolog/prolog/indicators.pl').
:- initialization(main, main).

main :-
    json_read_dict(current_input, [Required, Rows]),
    roll(Rows, [], 0, Required, Snapshots),
    json_write_dict(current_output, Snapshots, [width(0)]).

% Historique inversé : ne conserver que les 199 prédécesseurs de la prochaine clôture.
roll([], _, _, _, []).
roll([Row|Tail], History, Count, Required, [Result|Rest]) :-
    Row = [H,L,C,V], maplist(number, [H,L,C,V]),
    Window = [Row|History], N is Count + 1,
    ( N < Required -> Result = null ; once(snapshot(Window, Result)) ),
    ( N >= 200 -> once(take_n(199, Window, Next)) ; Next = Window ),
    roll(Tail, Next, N, Required, Rest).

columns([], [], [], [], []).
columns([[H,L,C,V]|Rows], [H|Hs], [L|Ls], [C|Cs], [V|Vs]) :-
    columns(Rows, Hs, Ls, Cs, Vs).

snapshot(Window, _{emaFast:Fast, emaSlow:Slow, macd:Macd, atr:Atr, rsi:Rsi,
                   historicalVolatility:Hv, momentum:Momentum, trendStrength:Adx,
                   plusDi:Plus, minusDi:Minus, periodicReturns:_{'1':R1,'5':R5,'20':R20},
                   ohlcvVwap:Vwap, vwapDeviation:Deviation, volumeTrend:Trend,
                   relativeVolume:Relative, volumeSpike:Spike}) :-
    reverse(Window, Rows), columns(Rows, H, L, C, V),
    ema(C, 9, Fast), ema(C, 21, Slow), macd(C, 9, 21, Macd),
    atr(H, L, C, 14, Atr), rsi_wilder(C, 14, Rsi),
    last_n(H, 28, H28), last_n(L, 28, L28), last_n(C, 28, C28),
    trend_strength_di(H28, L28, C28, 14, Adx, Plus, Minus),
    last_n(C28, 21, C21), historical_volatility(C21, 20, Hv),
    momentum(C21, 10, Momentum), periodic_return(C21, 1, R1),
    periodic_return(C21, 5, R5), periodic_return(C21, 20, R20),
    last_n(V, 21, V21), V21 = [_|V20], take_n(20, V21, Reference),
    sum_values(V20, Total), sum_values(Reference, Previous),
    ( Total > 0 ->
        ohlcv_vwap(H28, L28, C21, V20, 20, Vwap),
        last_value(C21, Close), vwap_deviation(Close, Vwap, Deviation),
        volume_trend(V20, 20, Trend)
    ; Vwap = null, Deviation = null, Trend = null ),
    ( Previous > 0 ->
        relative_volume(V21, 20, Relative), volume_spike(Relative, 2, Flag),
        ( Flag =:= 1 -> Spike = true ; Spike = false )
    ; Relative = null, Spike = null ).
